// Regression tests: hostile or broken input must not stop the process, blame the wrong agent or blind the detector.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ActionEvent } from '../../../contracts/types.ts';
import { startStack } from '../../../sim/stack.ts';
import { createReceiptWriter, verifyChain } from '../../gateway/src/receipts.ts';
import { closeServer, listen } from '../../lib/http.ts';
import { createDetector } from './detector.ts';
import { httpFleet } from './runtime.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'rc-'));
const quiet = () => startStack({ dataDir: tmp(), fleet: false, tickMs: 0, uiDir: tmp() });
const post = async (url: string, body: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() as any };
};
/** fetch() normalises URLs, so send the request line by hand. */
const rawStatus = (base: string, path: string) => new Promise<number>((resolve, reject) => {
  const u = new URL(base); let data = '';
  const s = net.connect(Number(u.port), u.hostname, () => s.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
  s.on('data', d => data += d).on('error', reject).on('close', () => resolve(Number(data.split(' ')[1])));
});
const ev = (o: Partial<ActionEvent> = {}): ActionEvent => ({ ts: Date.now(), gatewayId: 'g', receiptId: 'g:0', agentId: 'kyc-refresh', tool: 'kyc.lookup', argsHash: 'h', verdict: 'allow', code: 'OK', costUsd: 0, latencyMs: 0, governed: true, ...o });

test('malformed URLs get a 400 and every server stays up', async () => {
  const s = await quiet();
  try {
    for (const [base, path] of [[s.control.url, '/v1/agents/%'], [s.control.url, '/%'], [s.control.url, '//'], [s.gateways[0].url, '//'], [s.tools.url, '//']])
      assert.equal(await rawStatus(base, path), 400, path);
    assert.equal((await fetch(`${s.control.url}/healthz`)).status, 200);
  } finally { await s.close(); }
});

test('detector: calls with an unverified identity are not held against the named agent', () => {
  for (const code of ['UNAUTHENTICATED', 'IDENTITY_MISMATCH']) {
    const d = createDetector(), t0 = 1_000_000;
    for (let t = 0; t < 8000; t += 25) d.observe(ev({ ts: t0 + t, verdict: 'deny', code }));
    assert.deepEqual(d.evaluate(t0 + 8000), [], code);
  }
});

test('events: malformed entries are skipped and control keeps working', async () => {
  const s = await quiet();
  try {
    const r = await post(`${s.control.url}/v1/events`, { events: [null, 7, { agentId: 'kyc-refresh' }, ev()] });
    assert.deepEqual([r.status, r.body.accepted], [200, 1]);
    assert.equal((await fetch(`${s.control.url}/v1/fleet`)).status, 200);
    assert.equal((await post(`${s.control.url}/v1/agents/kyc-refresh/kill`, {})).body.stage, 'proof');
  } finally { await s.close(); }
});

test('gateway: oversized or non-string names are refused before they reach the event queue', async () => {
  const s = await quiet();
  try {
    const gw = s.gateways[0].url, long = 'a'.repeat(129);
    for (const bad of [{ tool: long }, { agentId: long }, { taskId: long }, { targetAgentId: 5 }, { model: long }])
      assert.equal((await post(`${gw}/v1/act`, { agentId: 'kyc-refresh', tool: 'kyc.lookup', ...bad })).status, 400, Object.keys(bad)[0]);
  } finally { await s.close(); }
});

test('budgets hold under concurrent calls, and a failed call gives its reservation back', async () => {
  const s = await quiet();
  try {
    const rec = structuredClone(s.control.registry.get('invoice-recon')!);
    s.control.registry.upsert({ ...rec, budgets: { perHourUsd: 0.001, perDayUsd: 1, perTaskUsd: 1 } }); // 5 ledger.read calls
    await new Promise(r => setTimeout(r, 400));
    const token = (await post(`${s.control.url}/v1/identity/token`, { agentId: rec.id })).body.token;
    const act = (args: object) => s.gateways[0].forward(token, { agentId: rec.id, tool: 'ledger.read', args: { ...args }, taskId: 't' });
    for (let i = 0; i < 10; i++) assert.equal((await act({ accountId: '' })).body.code, 'TOOL_ERROR'); // errors cost nothing
    const out = await Promise.all(Array.from({ length: 30 }, (_, i) => act({ accountId: String(i + 1) })));
    assert.equal(out.filter(o => o.body.verdict === 'allow').length, 5);
    assert.ok(out.filter(o => o.body.verdict !== 'allow').every(o => o.body.code === 'BUDGET_EXCEEDED'));
  } finally { await s.close(); }
});

test('registry: an incomplete record is refused and does not replace the working one', async () => {
  const s = await quiet();
  try {
    const good = s.control.registry.get('kyc-refresh')!;
    const r = await post(`${s.control.url}/v1/agents`, { id: good.id, owner: good.owner, scopes: good.scopes, lifecycleState: 'shadow' });
    assert.deepEqual([r.status, r.body.code], [422, 'BAD_RECORD']);
    assert.ok(s.control.registry.get('kyc-refresh')!.budgets);
    assert.equal((await post(`${s.control.url}/v1/agents`, good)).status, 201);
  } finally { await s.close(); }
});

test('receipts: a partial last record is set aside and the chain resumes', () => {
  const dir = tmp(); mkdirSync(dir, { recursive: true });
  const f = join(dir, 'g.jsonl'), rec = { agentId: 'a', tool: 't', argsHash: 'h', verdict: 'allow' as const, code: 'OK', costUsd: 0 };
  const w = createReceiptWriter(f, 'g'); w.append(rec); w.append(rec); w.close();
  appendFileSync(f, '{"seq":2,"ts');
  const w2 = createReceiptWriter(f, 'g'); assert.equal(w2.append(rec).seq, 2); w2.close();
  assert.deepEqual(verifyChain(f), { ok: true, count: 3 });
  assert.equal(readFileSync(`${f}.torn`, 'utf8'), '{"seq":2,"ts\n');
});

test('remote fleet: a failed stop is an error, not a success', async () => {
  const server = http.createServer((_q, res) => { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"error":"boom"}'); });
  const url = await listen(server);
  try { await assert.rejects(httpFleet(url).stop('kyc-refresh'), /returned 500/); }
  finally { await closeServer(server); }
});
