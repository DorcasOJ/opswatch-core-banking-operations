import { useState } from 'react';
import { REVERSAL_SLA_MIN, THRESHOLDS, can } from '../shared/rules.ts';
import { USERS } from '../shared/users.ts';
import type { Alert, ReconException, Resolution, TxnStatus, TxnType } from '../shared/types.ts';
import { LineChart } from './chart.tsx';
import { Button, Decision, Loaded, Pill, Tile, ago, duration, naira, useApp, useLoad, when, words } from './ui.tsx';

const who = (id: string | null) => (id ? USERS.find((u) => u.id === id)?.name ?? words(id) : '—');

// ---------- Overview ----------

export function Overview() {
  const { client } = useApp();
  const metrics = useLoad(() => client.metrics());
  const alerts = useLoad(() => client.alerts(false));
  return (
    <>
      <Loaded state={metrics}>{(m) => (
        <div className="tiles six">
          <Tile label="Owed to customers" value={naira(m.owedKobo)} note={`${m.owedCount} failed debits not yet reversed`} tone={m.owedCount ? 'bad' : undefined} />
          <Tile label="Reversals on time" value={m.reversalSlaPct === null ? '—' : `${m.reversalSlaPct}%`} note="Completed or overdue reversals" />
          <Tile label="Open exceptions" value={m.openExceptions} note={m.oldestExceptionMin === null ? 'Nothing waiting' : `Oldest ${duration(m.oldestExceptionMin)}`} />
          <Tile label="Success rate, 24 h" value={`${m.successRatePct}%`} note={`${m.failed24h} failed of ${m.volume24h}`} />
          <Tile label="Unconfirmed" value={m.pending} note="Pending transactions" />
          <Tile label="Median time to acknowledge" value={m.medianAckMin === null ? '—' : duration(m.medianAckMin)} note={m.medianAckMin === null ? 'No alert acknowledged yet' : 'Alerts'} />
        </div>
      )}</Loaded>
      <section>
        <div className="head"><h2>Needs attention</h2><a href="#alerts">All alerts</a></div>
        <Loaded state={alerts}>{(list) => <AlertList alerts={list.slice(0, 6)} />}</Loaded>
      </section>
    </>
  );
}

// ---------- Transactions ----------

export function Transactions({ filter, setFilter }: { filter: Filter; setFilter: (f: Filter) => void }) {
  const { client } = useApp();
  const size = 15;
  const state = useLoad(
    () => client.transactions({ status: filter.status || undefined, type: filter.type || undefined, search: filter.search, limit: size, offset: filter.page * size }),
    [filter],
  );
  const change = (patch: Partial<Filter>) => setFilter({ ...filter, page: 0, ...patch });
  return (
    <section>
      <div className="filters">
        <label>Search<input id="search" placeholder="Reference or account" value={filter.search} onChange={(e) => change({ search: e.target.value })} /></label>
        <label>Status
          <select id="status" value={filter.status} onChange={(e) => change({ status: e.target.value as Filter['status'] })}>
            <option value="">All</option>{['SUCCESSFUL', 'PENDING', 'FAILED'].map((s) => <option key={s} value={s}>{words(s)}</option>)}
          </select>
        </label>
        <label>Type
          <select id="type" value={filter.type} onChange={(e) => change({ type: e.target.value as Filter['type'] })}>
            <option value="">All</option>{Object.keys(REVERSAL_SLA_MIN).map((s) => <option key={s} value={s}>{words(s)}</option>)}
          </select>
        </label>
      </div>
      <Loaded state={state}>{({ items, total }) => (
        <>
          <div className="scroll">
            <table>
              <thead><tr><th>Reference</th><th>Account</th><th className="num">Amount</th><th>Type</th><th>Status</th><th>Time (WAT)</th><th>Failure reason</th></tr></thead>
              <tbody>
                {items.map((t) => (
                  <tr key={t.id}>
                    <td><a className="mono" href={`#t-${t.id}`}>{t.reference}</a></td>
                    <td className="mono">{t.accountRef}</td>
                    <td className="num mono">{naira(t.amountKobo)}</td>
                    <td>{words(t.type)}</td>
                    <td><Pill value={t.status} /></td>
                    <td className="mono">{when(t.createdAt)}</td>
                    <td className="reason">{t.failureReason ?? ''}</td>
                  </tr>
                ))}
                {!items.length && <tr><td colSpan={7} className="muted">No transactions match these filters.</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="pager">
            <span className="muted">{total ? `${filter.page * size + 1}–${filter.page * size + items.length} of ${total}` : '0 results'}</span>
            <button type="button" disabled={!filter.page} onClick={() => setFilter({ ...filter, page: filter.page - 1 })}>Newer</button>
            <button type="button" disabled={(filter.page + 1) * size >= total} onClick={() => setFilter({ ...filter, page: filter.page + 1 })}>Older</button>
          </div>
        </>
      )}</Loaded>
    </section>
  );
}
export interface Filter { search: string; status: TxnStatus | ''; type: TxnType | ''; page: number }

// ---------- Investigation ----------

export function Investigation({ id }: { id: string }) {
  const { client, user, run } = useApp();
  const [reason, setReason] = useState('');
  const state = useLoad(() => client.investigate(id), [id]);
  return (
    <Loaded state={state}>{(v) => {
      const t = v.transaction;
      const p = v.provider;
      const pending = v.reversals.find((r) => r.state === 'AWAITING_APPROVAL');
      const left = v.reversalDueAt ? (Date.parse(v.reversalDueAt) - Date.now()) / 60_000 : null;
      return (
        <>
          <a href="#transactions">← Transactions</a>
          <div className="txnhead">
            <h2 className="mono">{t.reference}</h2>
            <span className="amount mono">{naira(t.amountKobo)}</span>
            <Pill value={t.status} />
            {t.reversalStatus !== 'NOT_REQUIRED' && <Pill value={t.reversalStatus} label={`Reversal: ${words(t.reversalStatus).toLowerCase()}`} />}
          </div>
          <p className="muted">{words(t.type)} · {t.accountRef} · via {t.provider} · {when(t.createdAt)}</p>
          {left !== null && (
            <p className={`notice ${left < 0 ? 'bad' : 'warn'}`}>
              Customer is owed {naira(t.amountKobo)}. {left < 0 ? `Reversal is ${duration(-left)} overdue.` : `Reversal is due in ${duration(left)}.`}
            </p>
          )}
          <div className="split">
            <section>
              <h3>Our record and the provider's</h3>
              <div className="scroll">
                <table>
                  <thead><tr><th></th><th>Internal</th><th>Provider</th></tr></thead>
                  <tbody>
                    <tr className={p && p.status === t.status ? '' : 'differs'}><th>Status</th><td><Pill value={t.status} /></td><td>{p ? <Pill value={p.status} /> : 'No record'}</td></tr>
                    <tr className={p && p.amountKobo === t.amountKobo ? '' : 'differs'}><th>Amount</th><td className="mono">{naira(t.amountKobo)}</td><td className="mono">{p ? naira(p.amountKobo) : '—'}</td></tr>
                    <tr><th>Reference</th><td className="mono">{t.reference}</td><td className="mono">{p?.providerRef ?? '—'}</td></tr>
                  </tbody>
                </table>
              </div>
              {t.failureReason && <p><strong>Error:</strong> <span className="mono">{t.failureCode}</span> {t.failureReason}</p>}
              {v.exceptions.map((e) => (
                <p key={e.id}><a href="#reconciliation">Reconciliation exception</a>: {words(e.type)} <Pill value={e.state} /></p>
              ))}
            </section>
            <section className="actions">
              <h3>Next action</h3>
              {t.status === 'PENDING' && (
                <>
                  <p>The outcome is unconfirmed. Ask the provider before doing anything with the money.</p>
                  <Button permission="requery" kind="primary" onClick={() => run(() => client.requery(t.id))}>Requery provider</Button>
                </>
              )}
              {pending ? (
                <>
                  <p><strong>{who(pending.requestedBy)}</strong> requested a reversal: “{pending.reason}”</p>
                  <Decision id={pending.id} requestedBy={pending.requestedBy} permission="decideReversal" decide={(a, n) => client.decideReversal(pending.id, a, n)} />
                </>
              ) : !v.reversalBlocker ? (
                <div className="form">
                  <label htmlFor="reason">Why should this be reversed?</label>
                  <input id="reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Provider confirms failure" />
                  <Button permission="requestReversal" kind="primary" onClick={() => run(() => client.requestReversal(t.id, reason)).then((ok) => ok && setReason(''))}>Request reversal</Button>
                  {!can(user.role, 'requestReversal') && <p className="muted">Switch to an operations role to request it.</p>}
                </div>
              ) : <p className="muted">{v.reversalBlocker}</p>}
              {v.reversals.filter((r) => r.state !== 'AWAITING_APPROVAL').map((r) => (
                <p key={r.id}>Reversal <Pill value={r.state === 'REJECTED' ? 'FAILED' : r.state} label={words(r.state)} /> by {who(r.decidedBy)}, {r.decidedAt && when(r.decidedAt)}</p>
              ))}
            </section>
          </div>
          <div className="split">
            <section>
              <h3>Timeline and status changes</h3>
              <ol className="timeline">
                {v.events.map((e) => (
                  <li key={e.id} className={e.kind === 'ERROR' ? 'error' : ''}>
                    <time className="mono">{when(e.at)}</time>
                    <span>{e.message}{e.toStatus && <span className="change mono">{e.fromStatus ?? 'NEW'} → {e.toStatus}</span>}</span>
                    <span className="muted">{words(e.kind)} · {who(e.actor)}</span>
                  </li>
                ))}
              </ol>
            </section>
            <section>
              <h3>API responses</h3>
              {v.apiCalls.map((c) => (
                <article key={c.id} className="call">
                  <div className="mono"><b>{c.method}</b> {c.endpoint}</div>
                  <div className="muted">{c.service} · HTTP {c.httpStatus ?? 'none'} · code {c.responseCode ?? 'none'} · {c.latencyMs.toLocaleString()} ms</div>
                  {c.error && <div><Pill value="FAILED" label={c.error} /></div>}
                  <pre>{JSON.stringify(c.responseBody, null, 2)}</pre>
                </article>
              ))}
            </section>
          </div>
        </>
      );
    }}</Loaded>
  );
}

// ---------- Reconciliation ----------

const TABS = [['action', 'Needs action'], ['approval', 'Awaiting approval'], ['resolved', 'Resolved']] as const;

export function Reconciliation() {
  const { client } = useApp();
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('action');
  const state = useLoad(() => client.reconciliation());
  return (
    <Loaded state={state}>{({ summary, exceptions, transactionIds }) => {
      const inTab = (e: ReconException) => tab === 'approval' ? e.state === 'AWAITING_APPROVAL' : tab === 'resolved' ? e.state === 'RESOLVED' : e.state === 'OPEN' || e.state === 'ESCALATED';
      const shown = exceptions.filter(inTab);
      return (
        <>
          <div className="tiles">
            <Tile label="Match rate" value={`${summary.matchRatePct}%`} note={`${summary.compared} references compared`} />
            <Tile label="Mismatches" value={summary.mismatched} note="Unresolved" tone={summary.mismatched ? 'bad' : undefined} />
            <Tile label="Awaiting review" value={summary.awaitingReview} note="Need a supervisor" />
            <Tile label="Escalated" value={summary.escalated} note="With the provider" />
          </div>
          <div className="tabs" role="tablist">
            {TABS.map(([key, label]) => <button type="button" role="tab" aria-selected={tab === key} key={key} onClick={() => setTab(key)}>{label}</button>)}
          </div>
          <div className="list">
            {shown.map((e) => <ExceptionCard key={e.id} e={e} txnId={transactionIds[e.reference]} />)}
            {!shown.length && <p className="muted">Nothing in this queue.</p>}
          </div>
        </>
      );
    }}</Loaded>
  );
}

function ExceptionCard({ e, txnId }: { e: ReconException; txnId?: string }) {
  const { client, run } = useApp();
  const acceptable = e.type === 'STATUS_MISMATCH' && e.providerStatus !== 'PENDING';
  const [resolution, setResolution] = useState<Resolution>(acceptable ? 'ACCEPT_PROVIDER_STATUS' : 'ESCALATE_TO_PROVIDER');
  const [note, setNote] = useState('');
  const side = (status: string | null, amount: number | null) => status ? <><Pill value={status} /> <span className="mono">{naira(amount!)}</span></> : <span>No record</span>;
  return (
    <article className="exception">
      <div>
        <div className="row">
          {txnId ? <a className="mono" href={`#t-${txnId}`}>{e.reference}</a> : <span className="mono">{e.reference}</span>}
          <strong>{words(e.type)}</strong><Pill value={e.state} />
        </div>
        <dl>
          <dt>Internal</dt><dd>{side(e.internalStatus, e.internalAmountKobo)}</dd>
          <dt>Provider</dt><dd>{side(e.providerStatus, e.providerAmountKobo)}</dd>
          <dt>Raised</dt><dd>{ago(e.createdAt)}</dd>
          {e.proposedResolution && <><dt>Proposal</dt><dd>{words(e.proposedResolution)} by {who(e.proposedBy)}: “{e.proposalNote}”</dd></>}
          {e.decidedBy && <><dt>Decided by</dt><dd>{who(e.decidedBy)}</dd></>}
        </dl>
      </div>
      {(e.state === 'OPEN' || e.state === 'ESCALATED') && (
        <div className="form">
          <label htmlFor={`res-${e.id}`}>Proposed resolution</label>
          <select id={`res-${e.id}`} value={resolution} onChange={(ev) => setResolution(ev.target.value as Resolution)}>
            {acceptable && <option value="ACCEPT_PROVIDER_STATUS">Accept provider status</option>}
            <option value="ESCALATE_TO_PROVIDER">Escalate to provider</option>
            <option value="CLOSE_WITH_NOTE">Close with note</option>
          </select>
          <label htmlFor={`pn-${e.id}`}>Evidence or note</label>
          <input id={`pn-${e.id}`} value={note} onChange={(ev) => setNote(ev.target.value)} placeholder="What did you check?" />
          <Button permission="proposeResolution" kind="primary" onClick={() => run(() => client.propose(e.id, resolution, note))}>Send for approval</Button>
        </div>
      )}
      {e.state === 'AWAITING_APPROVAL' && <Decision id={e.id} requestedBy={e.proposedBy} permission="decideResolution" decide={(a, n) => client.decide(e.id, a, n)} />}
    </article>
  );
}

// ---------- API health ----------

export function Health() {
  const { client } = useApp();
  const state = useLoad(() => client.apiHealth());
  return (
    <Loaded state={state}>{({ services, failedRequests }) => (
      <>
        <p className="muted">State uses the last {THRESHOLDS.healthWindowMin} minutes. Degraded means errors above {THRESHOLDS.errorRatePct}% or p95 latency above {THRESHOLDS.p95Ms.toLocaleString()} ms. Charts show 24 hours; dashed lines mark those limits.</p>
        <div className="services">
          {services.map((s) => (
            <article key={s.service} className="service">
              <div className="head"><h3 className="mono">{s.service}</h3><Pill value={s.state} /></div>
              <dl className="stats">
                <div><dt>Uptime 24 h</dt><dd>{s.uptimePct}%</dd></div>
                <div><dt>Error rate now</dt><dd>{s.errorRatePct}%</dd></div>
                <div><dt>p95 now</dt><dd>{s.p95Ms.toLocaleString()} ms</dd></div>
                <div><dt>Failed requests 24 h</dt><dd>{s.failed24h.toLocaleString()}</dd></div>
              </dl>
              <LineChart title="Error rate, hourly" unit="%" limit={THRESHOLDS.errorRatePct} points={s.series.map((x) => ({ at: x.at, value: x.errorRatePct }))} />
              <LineChart title="Worst p95 latency, hourly" unit=" ms" limit={THRESHOLDS.p95Ms} points={s.series.map((x) => ({ at: x.at, value: x.p95Ms }))} />
            </article>
          ))}
        </div>
        <section>
          <h2>Failed requests</h2>
          <div className="scroll">
            <table>
              <thead><tr><th>Time (WAT)</th><th>Service</th><th>Request</th><th className="num">HTTP</th><th className="num">Latency</th><th>Error</th></tr></thead>
              <tbody>
                {failedRequests.map((c) => (
                  <tr key={c.id}>
                    <td className="mono">{when(c.at)}</td><td>{c.service}</td>
                    <td className="mono">{c.transactionId ? <a href={`#t-${c.transactionId}`}>{c.method} {c.endpoint}</a> : `${c.method} ${c.endpoint}`}</td>
                    <td className="num mono">{c.httpStatus}</td><td className="num mono">{c.latencyMs.toLocaleString()} ms</td><td>{c.error}</td>
                  </tr>
                ))}
                {!failedRequests.length && <tr><td colSpan={6} className="muted">No failed requests in the last 24 hours.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      </>
    )}</Loaded>
  );
}

// ---------- Alerts ----------

function AlertList({ alerts }: { alerts: Alert[] }) {
  const { client, run, openReference } = useApp();
  if (!alerts.length) return <p className="muted">No alerts. New failures, delays, mismatches and API problems appear here.</p>;
  return (
    <ul className="alerts">
      {alerts.map((a) => (
        <li key={a.id}>
          <Pill value={a.severity} />
          <div>
            <div>{a.message}</div>
            <div className="muted">{words(a.type)} · raised {ago(a.createdAt)}{a.acknowledgedBy && ` · acknowledged by ${who(a.acknowledgedBy)}`}</div>
          </div>
          <div className="row">
            {a.type === 'API_FAILURE' ? <a href="#health">View service</a>
              : a.type === 'FAILURE_SPIKE' ? <a href="#transactions">View transactions</a>
              : a.type === 'RECON_MISMATCH' ? <a href="#reconciliation">Review</a>
              : <button type="button" className="link" onClick={() => openReference(a.entityId)}>Investigate</button>}
            {a.state === 'OPEN' ? <Button permission="acknowledgeAlert" onClick={() => run(() => client.acknowledge(a.id))}>Acknowledge</Button> : <Pill value={a.state} />}
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Alerts() {
  const { client } = useApp();
  const [all, setAll] = useState(false);
  const state = useLoad(() => client.alerts(all), [all]);
  return (
    <section>
      <label className="check"><input id="resolved" type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show resolved alerts</label>
      <Loaded state={state}>{(list) => <AlertList alerts={list} />}</Loaded>
    </section>
  );
}

// ---------- Audit log ----------

export function Audit() {
  const { client, user } = useApp();
  const [term, setTerm] = useState('');
  const state = useLoad(() => (can(user.role, 'viewAudit') ? client.audit() : Promise.resolve([])), []);
  if (!can(user.role, 'viewAudit')) return <p className="notice">Only supervisors and auditors can read the audit log. Switch role at the top of the page.</p>;
  const diff = (before: Record<string, unknown> | null, after: Record<string, unknown> | null) =>
    [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].map((k) => (
      <div key={k} className="mono diff"><span className="muted">{k}</span> <del>{String(before?.[k] ?? '—')}</del> → <ins>{String(after?.[k] ?? '—')}</ins></div>
    ));
  return (
    <section>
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
