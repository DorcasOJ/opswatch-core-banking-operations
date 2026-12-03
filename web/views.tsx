import { useState } from 'react';
import { can } from '../shared/rules.ts';
import { AlertList } from './alerts.tsx';
import { Loaded, Tile, channel, duration, naira, useApp, useLoad, when, who, words } from './ui.tsx';

// ---------- Overview ----------

export function Overview() {
  const { client, showType, showActions } = useApp();
  const metrics = useLoad(() => client.metrics());
  const alerts = useLoad(() => client.alerts(false));
  return (
    <Loaded state={metrics}>{(m) => (
      <>
        <div className="tiles six">
          <Tile label="Owed to customers" value={naira(m.owedKobo)} note={`${m.owedCount} failed debits not yet reversed`} tone={m.owedCount ? 'bad' : undefined} />
          <Tile label="Transactions needing action" value={m.needsAction} note="Open the work list" onClick={showActions} />
          <Tile label="Open exceptions" value={m.openExceptions} note={m.oldestExceptionMin === null ? 'Nothing waiting' : `Oldest ${duration(m.oldestExceptionMin)}`} />
          <Tile label="Success rate, 24 h" value={`${m.successRatePct}%`} note={`${m.failed24h} failed of ${m.volume24h}; ${m.pending} unconfirmed`} />
          <Tile label="Reversals on time" value={m.reversalSlaPct === null ? '—' : `${m.reversalSlaPct}%`} note="Completed or overdue reversals" />
          <Tile label="Median time to acknowledge" value={m.medianAckMin === null ? '—' : duration(m.medianAckMin)} note={m.medianAckMin === null ? 'No alert acknowledged yet' : `${m.openAlerts} active alerts`} />
        </div>
        <section>
          <h2>Channels, last 24 hours</h2>
          <div className="scroll">
            <table>
              <thead><tr><th>Channel</th><th className="num">Volume</th><th className="num">Success</th><th className="num">Pending</th><th className="num">Need action</th><th className="num">Owed</th></tr></thead>
              <tbody>
                {m.channels.map((c) => (
                  <tr key={c.type}>
                    <td><button type="button" className="link" onClick={() => showType(c.type)}>{channel(c.type)}</button></td>
                    <td className="num mono">{c.volume}</td><td className="num mono">{c.volume ? `${c.successRatePct}%` : '—'}</td>
                    <td className="num mono">{c.pending}</td><td className="num mono">{c.needsAction}</td><td className="num mono">{naira(c.owedKobo)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section>
          <div className="head"><h2>Needs attention</h2><a href="#alerts">All alerts</a></div>
          <Loaded state={alerts}>{(list) => <AlertList alerts={list.slice(0, 5)} brief />}</Loaded>
        </section>
      </>
    )}</Loaded>
  );
}

// ---------- Audit log ----------

export function Audit() {
  const { client, user } = useApp();
  const [term, setTerm] = useState('');
  const state = useLoad(() => (can(user.role, 'viewAudit') ? client.audit() : Promise.resolve([])), []);
  if (!can(user.role, 'viewAudit')) return <p className="notice">Only supervisors, operations managers and auditors can read the audit log. Switch role at the top of the page.</p>;
  const diff = (before: Record<string, unknown> | null, after: Record<string, unknown> | null) =>
    [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].map((k) => (
      <div key={k} className="mono diff"><span className="muted">{k}</span> <del>{String(before?.[k] ?? '—')}</del> → <ins>{String(after?.[k] ?? '—')}</ins></div>
    ));
  return (
    <section>
      <p className="muted">Latest 200 entries. Entries cannot be edited or deleted.</p>
      <div className="filters"><label>Filter<input id="audit-filter" placeholder="Reference, person or action" value={term} onChange={(e) => setTerm(e.target.value)} /></label></div>
      <Loaded state={state}>{(entries) => (
        <div className="scroll">
          <table>
            <thead><tr><th>When (WAT)</th><th>Who</th><th>Action</th><th>Record</th><th>Before → after</th><th>Reason</th></tr></thead>
            <tbody>
              {entries.filter((a) => `${a.entityId} ${who(a.actorId)} ${words(a.action)}`.toLowerCase().includes(term.toLowerCase())).map((a) => (
                <tr key={a.id}>
                  <td className="mono">{when(a.at)}</td><td>{who(a.actorId)}</td><td>{words(a.action)}</td>
                  <td className="mono">{a.entityId}</td><td>{diff(a.before, a.after)}</td><td className="reason">{a.reason ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}</Loaded>
    </section>
  );
}
