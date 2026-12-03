import { useState } from 'react';
import { THRESHOLDS, can } from '../shared/rules.ts';
import { USERS } from '../shared/users.ts';
import type { Alert, TxnType } from '../shared/types.ts';
import { Button, Loaded, Pill, ago, useApp, useLoad, when, who, words } from './ui.tsx';

const OWNERS = USERS.filter((u) => can(u.role, 'acknowledgeAlert'));

export function AlertList({ alerts, brief }: { alerts: Alert[]; brief?: boolean }) {
  if (!alerts.length) return <p className="muted">No alerts here.</p>;
  return <ul className="alerts">{alerts.map((a) => <Row key={a.id} a={a} brief={brief} />)}</ul>;
}

function Row({ a, brief }: { a: Alert; brief?: boolean }) {
  const { client, user, run, showType } = useApp();
  const [taking, setTaking] = useState(false);
  const [comment, setComment] = useState('');
  const [owner, setOwner] = useState('');
  const mine = can(user.role, 'acknowledgeAlert') ? user.id : OWNERS[0]!.id;
  return (
    <li>
      <Pill value={a.severity} />
      <div>
        <div>{a.message}</div>
        <div className="muted">
          {words(a.type)} · raised {ago(a.createdAt)}
          {a.acknowledgedBy && a.acknowledgedAt && ` · acknowledged by ${who(a.acknowledgedBy)} at ${when(a.acknowledgedAt)}`}
          {a.ownerId && ` · owner ${who(a.ownerId)}`}
          {a.resolvedAt && ` · resolved ${when(a.resolvedAt)}`}
        </div>
        {a.ackComment && <div className="muted">“{a.ackComment}”</div>}
        {taking && a.state === 'NEW' && (
          <div className="inline">
            <label>Comment (optional)<input id={`ack-${a.id}`} value={comment} maxLength={500} placeholder="Checking with the switch" onChange={(e) => setComment(e.target.value)} /></label>
            <label>Owner
              <select id={`owner-${a.id}`} value={owner || mine} onChange={(e) => setOwner(e.target.value)}>
                {OWNERS.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </label>
            <button type="button" className="primary" onClick={() => void run(() => client.acknowledge(a.id, comment, owner || mine))}>Confirm</button>
            <button type="button" onClick={() => setTaking(false)}>Cancel</button>
          </div>
        )}
        {!brief && a.state === 'ACKNOWLEDGED' && (
          <div className="inline">
            <label>Reassign owner
              <select id={`assign-${a.id}`} value={a.ownerId ?? ''} disabled={!can(user.role, 'acknowledgeAlert')} onChange={(e) => void run(() => client.assign(a.id, e.target.value))}>
                {OWNERS.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </label>
          </div>
        )}
      </div>
      <div className="row">
        {a.type === 'API_FAILURE' ? <a href={`#health/${a.entityId}`}>View service</a>
          : a.type === 'FAILURE_SPIKE' ? <button type="button" className="link" onClick={() => showType(a.entityId as TxnType)}>View transactions</button>
          : a.type === 'RECON_MISMATCH' ? <a href={`#reconciliation/${a.entityId}`}>Open exception</a>
          : <a href={`#transactions/${a.entityId}`}>Investigate</a>}
        {a.state === 'NEW' ? (!taking && <Button permission="acknowledgeAlert" onClick={() => setTaking(true)}>Acknowledge</Button>) : <Pill value={a.state} />}
      </div>
    </li>
  );
}

const TABS = [['open', 'Active'], ['NEW', 'New'], ['ACKNOWLEDGED', 'Acknowledged'], ['RESOLVED', 'Resolved']] as const;

export function Alerts() {
  const { client } = useApp();
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('open');
  const [shown, setShown] = useState(20);
  const state = useLoad(() => client.alerts(true));
  const log = useLoad(() => client.notifications());
  const inTab = (key: string) => (a: Alert) => (key === 'open' ? a.state !== 'RESOLVED' : a.state === key);
  return (
    <>
      <p className="muted">
        Acknowledging means someone owns the problem. It does not resolve it and sends no message; an alert resolves only when its cause clears.
        Critical alerts notify the team at once, the supervisor if unacknowledged after {THRESHOLDS.ackEscalateMin} minutes, the operations manager if unresolved after {THRESHOLDS.resolveEscalateMin} minutes, and the team again when resolved.
      </p>
      <section>
        <div className="tabs" role="tablist">
          {TABS.map(([key, label]) => (
            <button type="button" role="tab" aria-selected={tab === key} key={key} onClick={() => { setTab(key); setShown(20); }}>
              {label}{state.data && ` (${state.data.filter(inTab(key)).length})`}
            </button>
          ))}
        </div>
        <Loaded state={state}>{(list) => {
          const matched = list.filter(inTab(tab));
          return (
            <>
              <AlertList alerts={matched.slice(0, shown)} />
              {matched.length > shown && <button type="button" onClick={() => setShown(shown + 20)}>Show more ({matched.length - shown} left)</button>}
            </>
          );
        }}</Loaded>
      </section>
      <section>
        <h2>Notification log</h2>
        <p className="muted">{client.live ? 'n8n collects waiting messages and marks them sent.' : 'This browser demo sends nothing. In the full system, n8n collects these messages and delivers them.'}</p>
        <Loaded state={log}>{(rows) => (
          <div className="scroll">
            <table>
              <thead><tr><th>Created (WAT)</th><th>Stage</th><th>To</th><th>Message</th><th>Delivery</th></tr></thead>
              <tbody>
                {rows.map((n) => (
                  <tr key={n.id}>
                    <td className="mono">{when(n.createdAt)}</td><td className="nowrap">{words(n.stage)}</td><td className="nowrap">{n.audience}</td><td className="reason">{n.message}</td>
                    <td className="nowrap">{n.sentAt ? `Sent ${when(n.sentAt)}` : client.live ? 'Waiting for n8n' : 'Queued for n8n (not sent in this demo)'}</td>
                  </tr>
                ))}
                {!rows.length && <tr><td colSpan={5} className="muted">No notifications yet.</td></tr>}
              </tbody>
            </table>
          </div>
        )}</Loaded>
      </section>
    </>
  );
}
