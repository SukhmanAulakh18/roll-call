import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Octagon } from 'lucide-react';
import type { AgentRecord } from '../../../contracts/types';
import { useStore } from '../store';
import { openReceipt, setUi } from '../ui-state';
import { Initials, NotMeasured, Sparkline, StateIcon, StateMark, VerdictChip, clock, ownerShort, stateLabel, usd, type AgentState } from '../ui';
import { computeStats } from '../graph';

const toolGroup = (t: string) => t.split('.')[0];

function Section({ title, count, children, open: o = true }: { title: string; count?: number; children: ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(o);
  return (
    <section className="ws-sec">
      <button className="ws-sec-h" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        <span>{title}</span>{count != null && <span className="ws-count measured">{count}</span>}
      </button>
      {open && <div className="ws-sec-b">{children}</div>}
    </section>
  );
}

export function Workspace({ id }: { id?: string }) {
  const agents = useStore((s) => s.agents);
  const states = useStore((s) => s.fleet?.states);
  const rates = useStore((s) => s.fleet?.spendPerMinUsd);
  const hist = useStore((s) => s.spendHist);
  const actions = useStore((s) => s.actions);
  const totals = useStore((s) => s.totals);
  const source = useStore((s) => s.source);
  const updatedAt = useStore((s) => s.updatedAt);
  const teams = useMemo(() => {
    const m = new Map<string, AgentRecord[]>();
    for (const a of agents) m.set(a.owner.team, [...(m.get(a.owner.team) ?? []), a]);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [agents]);
  const a = id ? agents.find((x) => x.id === id) : agents[0];
  // on a phone the agent list sits above the detail, so bring the detail into view after a pick (not on first load)
  const main = useRef<HTMLElement>(null);
  const prevId = useRef(id);
  useEffect(() => {
    if (prevId.current !== id && matchMedia('(max-width: 720px)').matches) main.current?.scrollIntoView();
    prevId.current = id;
  }, [id]);
  const go = (x: string) => { location.hash = `#/workspace/${encodeURIComponent(x)}`; };

  if (!agents.length) return <div className="workspace"><header className="page-h"><div><h1>Agent workspace</h1></div></header><p className="empty" role="status">{!updatedAt ? 'Loading records' : source === 'recorded' ? 'The recorded records did not load.' : <>No records loaded. Start the stack with <code className="measured">make stack</code>, or add <code className="measured">?fixture=1</code> to the address.</>}</p></div>;

  const nav = (
    <aside className="ws-nav" aria-label="Agents by team">
      {teams.map(([team, list]) => (
        <div key={team} className="ws-team">
          <h2 className="ws-team-h">{team}</h2>
          <ul>{list.map((x) => {
            const s = (states?.[x.id] ?? 'unknown') as AgentState;
            return (
              <li key={x.id}><a href={`#/workspace/${encodeURIComponent(x.id)}`} title={stateLabel(s)} aria-current={x.id === a?.id ? 'page' : undefined} onClick={(e) => { e.preventDefault(); go(x.id); }}>
                <StateIcon state={s} /><span>{x.name}</span><span className="visually-hidden">, {stateLabel(s)}</span></a></li>);
          })}</ul>
        </div>))}
    </aside>
  );
  if (!a) return <div className="workspace">{nav}<section className="ws-main" ref={main} aria-label="Agent not found"><h1>Agent not found</h1><p className="empty">No agent called <code className="measured">{id}</code>. Pick one from the list.</p></section></div>;

  const state = (states?.[a.id] ?? 'unknown') as AgentState;
  const mine = actions.filter((x) => x.agentId === a.id);
  const recent = mine.slice(-8).reverse();
  const stats = computeStats(actions, [a], Date.now());
  const rate = (t: string) => stats.rate.get(`${a.id}>${t}`) ?? 0;
  const calls = (t: string) => totals.calls[`${a.id}>${t}`] ?? 0;
  const denied = (t: string) => totals.denied[`${a.id}>${t}`] ?? 0;
  const groups = [...new Set(a.scopes.tools.map(toolGroup))];
  const cost = totals.cost[a.id] ?? 0;

  return (
    <div className="workspace">
      {nav}

      <section className="ws-main" ref={main} data-tour="workspace" aria-label={`${a.name} overview`}>
        <div className="ws-id">
          <Initials name={a.name} size={56} title={a.name} />
          <div><h1>{a.name}</h1><p className="measured muted">{a.id} · v{a.version}</p></div>
        </div>
        <p className="ws-purpose">{a.purpose}</p>
        <div className="ws-chips" aria-label="Tool groups it may call">
          {groups.map((g) => <span key={g} className="chip" title={a.scopes.tools.filter((t) => toolGroup(t) === g).join(', ')}>{g}</span>)}
        </div>
        <div className="ws-state"><StateMark state={state} /><span className="chip">{a.lifecycleState}</span><span className="chip">{a.riskRating} risk</span>
          <button className="btn btn--danger" onClick={() => setUi({ killId: a.id })} disabled={state === 'killed'}><Octagon size={16} aria-hidden />{state === 'killed' ? 'Already stopped' : 'Stop this agent'}</button></div>
        <dl className="ws-kpis">
          <div><dt>Spend rate</dt><dd className="measured">{typeof rates?.[a.id] === 'number' ? `${usd(rates[a.id], 3)}/min` : <NotMeasured cmd="make stack" />}</dd><Sparkline values={hist[a.id] ?? []} w={160} h={28} label="Spend per minute trend" /></div>
          <div><dt>Spend this session</dt><dd className="measured">{usd(cost, 3)}</dd></div>
          <div><dt>Owner</dt><dd><span className="owner"><Initials name={a.owner.name} size={22} />{ownerShort(a.owner.name)}</span></dd></div>
        </dl>
        <h2 className="sub">Recent decisions</h2>
        {recent.length ? <ul className="mini-list">{recent.map((x) => <li key={x.receiptId}><button className="linklike" onClick={() => openReceipt(x)}><span className="measured">{clock(x.ts)}</span> <span className="measured">{x.tool}</span> <VerdictChip v={x.verdict} code={x.code} /></button></li>)}</ul> : <p className="muted">None seen in this session.</p>}
      </section>

      <aside className="ws-cfg" aria-label={`${a.name} configuration`}>
        <p className="ws-ro muted">Read-only. Changes go through the lifecycle gate on the <a href={`#/agent/${a.id}`} onClick={() => setUi({ agentTab: 'lifecycle' })}>agent record</a>.</p>
        <Section title="Models" count={a.models.length}>
          <p className="taglist">{a.models.map((m) => <span className="tag" key={m}>{m}</span>)}</p>
          <p className="muted">Residency <span className="measured">{a.residency}</span></p>
        </Section>
        <Section title="Instructions">
          <h3 className="sub">Approved uses</h3>
          {a.approvedUses.length ? <ul className="ws-list">{a.approvedUses.map((u) => <li key={u}>{u}</li>)}</ul> : <p className="muted">None recorded</p>}
          <h3 className="sub">Limitations</h3>
          {a.limitations.length ? <ul className="ws-list">{a.limitations.map((u) => <li key={u}>{u}</li>)}</ul> : <p className="muted">None recorded</p>}
        </Section>
        <Section title="Tools" count={a.scopes.tools.length}>
          <ul className="mini-list">{a.scopes.tools.map((t) => (
            <li key={t} className="kv-row"><span className="measured">{t}</span>
              <span className="measured muted">{rate(t).toFixed(1)}/s · {calls(t)} calls{denied(t) ? ` · ${denied(t)} denied` : ''}</span></li>))}</ul>
          {a.argLimits?.length ? <><h3 className="sub">Argument limits</h3><ul className="ws-list">{a.argLimits.map((l) => <li key={l.tool + l.arg}><span className="measured">{l.tool}</span> {l.arg} up to <span className="measured">{l.max}</span></li>)}</ul></> : null}
        </Section>
        <Section title="Data" count={a.scopes.data.length} open={false}>
          <p className="taglist">{a.scopes.data.map((d) => <span className="tag" key={d}>{d.replace(/^synthetic-/, '')}</span>)}</p>
        </Section>
        <Section title="Budgets" open={false}>
          <p className="measured">{usd(a.budgets.perHourUsd)}/h · {usd(a.budgets.perDayUsd)}/day · {usd(a.budgets.perTaskUsd)}/task</p>
        </Section>
        <Section title="Evaluation" open={false}>
          {a.evaluation ? <p>{a.evaluation.passed ? 'Passed' : 'Failed'} on <span className="measured">{a.evaluation.date}</span></p> : <p className="muted">No evaluation on record</p>}
        </Section>
      </aside>
    </div>
  );
}
export default Workspace;
