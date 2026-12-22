import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, statSync, truncateSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Receipt } from '../../../contracts/types.ts';
import { canonicalJSON, sha256 } from '../../lib/hash.ts';

const CHUNK = 1 << 16;

/** Yields the non-empty lines of a file by reading 64 KiB at a time, so a log of any size never has to fit in one string. */
function* eachLine(file: string): Generator<string> {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(CHUNK);
    let rest = Buffer.alloc(0);
    for (let n = readSync(fd, buf, 0, CHUNK, null); n > 0; n = readSync(fd, buf, 0, CHUNK, null)) {
      rest = Buffer.concat([rest, buf.subarray(0, n)]);
      let nl: number;
      while ((nl = rest.indexOf(10)) >= 0) { const line = rest.subarray(0, nl).toString('utf8'); rest = rest.subarray(nl + 1); if (line.trim()) yield line; }
    }
    const tail = rest.toString('utf8');
    if (tail.trim()) yield tail;
  } finally { closeSync(fd); }
}

/** The last non-empty line, found by reading backwards from the end. Startup cost is independent of log size. */
function lastLine(file: string): string | undefined {
  const fd = openSync(file, 'r');
  try {
    let end = fstatSync(fd).size, tail = Buffer.alloc(0);
    while (end > 0) {
      const len = Math.min(CHUNK, end), buf = Buffer.allocUnsafe(len);
      end -= len; readSync(fd, buf, 0, len, end);
      tail = Buffer.concat([buf, tail]);
      const text = tail.toString('utf8').trimEnd();
      const nl = text.lastIndexOf('\n');
      if (nl >= 0) return text.slice(nl + 1);       // a whole last line is in hand
    }
    return tail.toString('utf8').trim() || undefined; // the file is a single line, or empty
  } finally { closeSync(fd); }
}

/** A crash or full disk mid-append can leave a last line with no newline. Keep a whole record; move a partial one aside so the chain resumes. */
function repairTail(file: string): void {
  const fd = openSync(file, 'r');
  let size: number, tail = Buffer.alloc(0);
  try {
    size = fstatSync(fd).size;
    for (let end = size; end > 0 && !tail.includes(10);) {
      const len = Math.min(CHUNK, end), buf = Buffer.allocUnsafe(len);
      end -= len; readSync(fd, buf, 0, len, end);
      tail = Buffer.concat([buf, tail]);
    }
  } finally { closeSync(fd); }
  tail = tail.subarray(tail.lastIndexOf(10) + 1);
  if (!tail.length) return;
  try { JSON.parse(tail.toString('utf8')); appendFileSync(file, '\n'); }
  catch {
    appendFileSync(`${file}.torn`, Buffer.concat([tail, Buffer.from('\n')]));
    truncateSync(file, size - tail.length);
    console.error(`receipts: moved a partial last record from ${file} to ${file}.torn`);
  }
}

const hashOf = (prevHash: string, r: Omit<Receipt, 'hash'>): string => sha256(prevHash + canonicalJSON(r));

/** Hash-chained JSONL, one chain per gateway. Writes are group-committed every `flushMs`; close() flushes. */
export function createReceiptWriter(file: string, gatewayId: string, flushMs = 20) {
  mkdirSync(dirname(file), { recursive: true });
  let seq = 0, prev = 'GENESIS';
  if (existsSync(file)) { // resume an existing chain
    repairTail(file);
    const line = lastLine(file);
    if (line) { const last = JSON.parse(line) as Receipt; seq = last.seq + 1; prev = last.hash; }
  }
  let buf: string[] = [];
  // On a failed write the records stay buffered for the next flush, and any partial write is cut off so the retry cannot duplicate it.
  const flush = () => {
    if (!buf.length) return;
    let size: number | undefined;
    try { size = existsSync(file) ? statSync(file).size : 0; appendFileSync(file, buf.join('')); buf = []; }
    catch (e) {
      console.error('receipts: write failed, will retry', e);
      try { if (size !== undefined && existsSync(file)) truncateSync(file, size); } catch { /* the next start repairs the tail */ }
    }
  };
  const timer = setInterval(flush, flushMs); timer.unref();
  return {
    append(f: Pick<Receipt, 'agentId' | 'tool' | 'argsHash' | 'verdict' | 'code' | 'costUsd'>, ts = Date.now()): { seq: number; id: string } {
      const body: Omit<Receipt, 'hash'> = { seq, ts, gatewayId, ...f, prevHash: prev };
      const hash = hashOf(prev, body);
      buf.push(JSON.stringify({ ...body, hash }) + '\n');
      prev = hash;
      return { seq, id: `${gatewayId}:${seq++}` };
    },
    flush,
    close() { clearInterval(timer); flush(); },
  };
}

export function verifyChain(file: string): { ok: boolean; count: number; brokenAt?: number; reason?: string } {
  if (!existsSync(file)) return { ok: false, count: 0, reason: 'file not found' };
  let prev = 'GENESIS', i = 0;
  for (const line of eachLine(file)) {
    let r: Receipt;
    try { r = JSON.parse(line); } catch { return { ok: false, count: i, brokenAt: i, reason: `record ${i} is not valid JSON` }; }
    const { hash, ...body } = r;
    if (r.seq !== i) return { ok: false, count: i, brokenAt: r.seq, reason: `sequence gap: expected ${i}, found ${r.seq}` };
    if (r.prevHash !== prev) return { ok: false, count: i, brokenAt: r.seq, reason: `record ${r.seq} does not link to the previous record` };
    if (hashOf(prev, body) !== hash) return { ok: false, count: i, brokenAt: r.seq, reason: `record ${r.seq} was modified: its hash does not match its contents` };
    prev = hash; i++;
  }
  return { ok: true, count: i };
}
