import { useState } from 'react';
import { CHANNELS, CHANNEL_TYPES } from '../shared/catalog.ts';
import { can, type NextAction } from '../shared/rules.ts';
import { OUTCOMES } from '../shared/service.ts';
import type { ProviderOutcome, TxnStatus, TxnType, ValueStatus } from '../shared/types.ts';
import { ACTION, Button, DEBIT, Loaded, NEED, NoteAction, Pill, channel, duration, fieldName, naira, useApp, useLoad, when, who, words } from './ui.tsx';
import type { Client } from './client.ts';

export interface Filter { search: string; status: TxnStatus | ''; type: TxnType | ''; action: NextAction | 'ANY' | ''; page: number }

export function Transactions({ filter, setFilter }: { filter: Filter; setFilter: (f: Filter) => void }) {
  const { client } = useApp();
  const size = 15;
  const state = useLoad(
    () => client.transactions({ status: filter.status || undefined, type: filter.type || undefined, action: filter.action || undefined, search: filter.search, limit: size, offset: filter.page * size }),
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
        <label>Channel
          <select id="type" value={filter.type} onChange={(e) => change({ type: e.target.value as Filter['type'] })}>
            <option value="">All</option>{CHANNEL_TYPES.map((s) => <option key={s} value={s}>{channel(s)}</option>)}
          </select>
        </label>
        <label>Action required
          <select id="action" value={filter.action} onChange={(e) => change({ action: e.target.value as Filter['action'] })}>
            <option value="">All</option><option value="ANY">Any action</option>
            {(Object.keys(ACTION) as NextAction[]).filter((a) => a !== 'NONE').map((a) => <option key={a} value={a}>{ACTION[a]}</option>)}
          </select>
        </label>
      </div>
      <Loaded state={state}>{({ items, total }) => (
        <>
          <div className="scroll">
            <table className="txns">
              <thead><tr><th>Reference</th><th>Channel</th><th className="num">Amount</th><th>Status</th><th>Debited</th><th>Reversal</th><th>Action</th><th>Time (WAT)</th><th>Reason</th></tr></thead>
              <tbody>
                {items.map((t) => (
                  <tr key={t.id}>
                    <td><a className="mono" href={`#transactions/${t.reference}`}>{t.reference}</a><div className="muted mono">{t.accountRef}</div></td>
                    <td>{channel(t.type)}</td>
                    <td className="num mono">{naira(t.amountKobo)}</td>
                    <td><Pill value={t.status} /></td>
                    <td>{DEBIT[t.debitStatus]}</td>
                    <td><Pill value={t.assessment.need} {...NEED[t.assessment.need]} /></td>
                    <td className="nowrap">{t.assessment.action === 'NONE' ? <span className="muted">No action</span>
                      : <a href={t.assessment.action === 'REVIEW_EXCEPTION' ? `#reconciliation/${t.reference}` : `#transactions/${t.reference}`}>{ACTION[t.assessment.action]}</a>}</td>
                    <td className="mono">{when(t.createdAt)}</td>
                    <td className="reason">{t.failureReason ?? ''}</td>
                  </tr>
                ))}
                {!items.length && <tr><td colSpan={9} className="muted">No transactions match these filters.</td></tr>}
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

// ---------- Investigation ----------

type View = Awaited<ReturnType<Client['investigate']>>;

export function Investigation({ reference }: { reference: string }) {
  const { client } = useApp();
  const state = useLoad(() => client.investigate(reference), [reference]);
  const simulator = useLoad(() => client.simulator(), []);
  return <Loaded state={state}>{(v) => <Detail v={v} canForce={Boolean(simulator.data?.available)} />}</Loaded>;
}

function Detail({ v, canForce }: { v: View; canForce: boolean }) {
  const t = v.transaction;
  const info = CHANNELS[t.type];
  const left = v.reversalDueAt ? (Date.parse(v.reversalDueAt) - Date.now()) / 60_000 : null;
  const need = NEED[v.assessment.need];
  const value = t.valueStatus === 'PARTIAL' && t.deliveredKobo !== null ? `Partly: ${naira(t.deliveredKobo)}`
    : { RECEIVED: 'Yes', NOT_RECEIVED: 'No', PARTIAL: 'Partly, amount not recorded', UNKNOWN: 'Unknown' }[t.valueStatus];
  const showReport = t.status === 'FAILED' || v.reversals.length > 0;
  return (
    <>
      <a href="#transactions">← Transactions</a>
      <div className="txnhead">
        <h2 className="mono">{t.reference}</h2>
        <span className="amount mono">{naira(t.amountKobo)}</span>
        <Pill value={t.status} />
      </div>
      <p className="muted">{info.label} · {t.accountRef} · via {t.provider} · {when(t.createdAt)}</p>

      <dl className="facts" aria-label="Decision summary">
        <div><dt>Customer debited</dt><dd>{DEBIT[t.debitStatus]}</dd></div>
        <div><dt>{info.valueLabel}</dt><dd>{value}</dd></div>
        <div><dt>Reversal</dt><dd><Pill value={v.assessment.need} {...need} /></dd></div>
        <div><dt>Action required</dt><dd>{ACTION[v.assessment.action]}</dd></div>
      </dl>
      {left !== null && (
        <p className={`notice ${left < 0 ? 'bad' : 'warn'}`}>
          Customer is owed {naira(v.owedKobo)}. {left < 0 ? `Reversal is ${duration(-left)} overdue.` : `Reversal is due in ${duration(left)}.`}
        </p>
      )}
      {v.alerts.map((a) => <p key={a.id} className="muted"><Pill value={a.severity} /> <a href="#alerts">Alert</a>: {a.message}</p>)}

      <div className="split">
        <NextStep v={v} canForce={canForce} />
        <section>
          {showReport ? <Report report={v.verification} /> : (
            <>
              <h3>Reversal eligibility</h3>
              <p className="muted">{t.status === 'PENDING' ? 'Eligibility cannot be decided until the final status is known. A timeout is pending, not failed.' : 'This payment did not fail, so no reversal check applies.'}</p>
            </>
          )}
        </section>
      </div>

      {v.lastRequery && (
        <section>
          <h3>Latest provider response</h3>
          <Response call={v.lastRequery} />
        </section>
      )}

      <section>
        <h3>{info.label} lifecycle</h3>
        <ol className="stages">
          {v.lifecycle.map((s) => (
            <li key={s.label} className={s.state}>
              <b>{s.label}</b>
              <span>{{ done: 'Done', failed: 'Did not happen', unknown: 'Unknown', waiting: 'Not yet' }[s.state]}</span>
            </li>
          ))}
        </ol>
      </section>

      <div className="split">
        <section>
          <h3>Our record and the provider's</h3>
          <Records v={v} />
          {t.failureReason && <p><strong>Error:</strong> <span className="mono">{t.failureCode}</span> {t.failureReason}</p>}
          {v.exceptions.map((e) => (
            <p key={e.id}><a href={`#reconciliation/${t.reference}`}>Reconciliation exception</a>: {words(e.type)} <Pill value={e.state} /></p>
          ))}
        </section>
        <section>
          <h3>Channel details</h3>
          <dl className="panel">
            {Object.entries(t.details).map(([k, x]) => <div className="pair" key={k}><dt>{fieldName(k)}</dt><dd className="mono">{x}</dd></div>)}
          </dl>
          <h3>How to investigate</h3>
          <ul className="checklist">{info.checklist.map((c) => <li key={c}>{c}</li>)}</ul>
        </section>
      </div>

      {v.reversals.length > 0 && (
        <section>
          <h3>Reversal history</h3>
          <div className="list">
            {v.reversals.map((r) => (
              <article key={r.id} className="call">
                <div className="row"><Pill value={r.state} /><span className="mono">{naira(r.amountKobo)}</span></div>
                <div>Requested by {who(r.requestedBy)}, {when(r.requestedAt)}: “{r.reason}”</div>
                {r.infoRequest && <div>Question: “{r.infoRequest}”{r.infoResponse && <> Answer: “{r.infoResponse}”</>}</div>}
                {r.decidedBy && <div>Decided by {who(r.decidedBy)}, {r.decidedAt && when(r.decidedAt)}</div>}
                {r.overrideReason && <div><Pill value="WARN" label="Override" /> “{r.overrideReason}”</div>}
              </article>
            ))}
          </div>
        </section>
      )}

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
          <h3>API requests and responses</h3>
          {v.apiCalls.map((c) => (
            <article key={c.id} className="call">
              <div className="mono"><b>{c.method}</b> {c.endpoint}</div>
              <div className="muted">{when(c.at)} · {c.service} · HTTP {c.httpStatus ?? 'none'} · code {c.responseCode ?? 'none'} · {c.latencyMs.toLocaleString()} ms</div>
              {c.error && <div><Pill value="FAILED" label={c.error} /></div>}
              <pre>{JSON.stringify(c.responseBody, null, 2)}</pre>
            </article>
          ))}
        </section>
      </div>
    </>
  );
}

function Response({ call }: { call: View['apiCalls'][number] }) {
  const body = (call.responseBody ?? {}) as Record<string, string | null>;
  const rows: [string, string | null | undefined][] = [
    ['Provider', body.provider ?? call.service], ['Reference', body.reference], ['Response code', body.responseCode ?? call.responseCode ?? 'None'],
    ['Message', body.message ?? call.error], ['Value delivered', body.valueStatus && words(body.valueStatus)],
    ['Requery time', when(call.at)], ['HTTP', `${call.httpStatus ?? 'none'} in ${call.latencyMs.toLocaleString()} ms`],
  ];
  return (
    <dl className="response">
      <div className="pair"><dt>Status</dt><dd><Pill value={body.status ?? 'UNKNOWN'} /></dd></div>
      {rows.filter(([, x]) => x).map(([k, x]) => <div className="pair" key={k}><dt>{k}</dt><dd className="mono">{x}</dd></div>)}
    </dl>
  );
}

function Report({ report }: { report: View['verification'] }) {
  return (
    <>
      <div className="head">
        <h3>Verification report</h3>
        <Pill value={report.outcome} />
      </div>
      <ul className="checks">
        {report.checks.map((c) => (
          <li key={c.key}>
            <Pill value={c.result} label={{ PASS: 'Pass', WARN: 'Unproven', FAIL: 'Fail' }[c.result]} />
            <div><b>{c.label}</b><span className="muted">{c.detail}</span></div>
          </li>
        ))}
      </ul>
      <p className="recommend"><b>Recommendation:</b> {report.recommendation} Refund amount checked: <span className="mono">{naira(report.amountKobo)}</span>.</p>
      <p className="muted">Fixed rules produce this report. No AI model approves or moves money.</p>
    </>
  );
}

function Records({ v }: { v: View }) {
  const t = v.transaction;
  const providers = v.providers.length ? v.providers : [null];
  return (
    <div className="scroll">
      <table>
        <thead><tr><th></th><th>Internal</th>{providers.map((p, i) => <th key={p?.id ?? i}>Provider{providers.length > 1 ? ` record ${i + 1}` : ''}</th>)}</tr></thead>
        <tbody>
          <tr className={providers.every((p) => p?.status === t.status) ? '' : 'differs'}><th>Status</th><td><Pill value={t.status} /></td>{providers.map((p, i) => <td key={i}>{p ? <Pill value={p.status} /> : 'No record'}</td>)}</tr>
          <tr className={providers.every((p) => p?.amountKobo === t.amountKobo) ? '' : 'differs'}><th>Amount</th><td className="mono">{naira(t.amountKobo)}</td>{providers.map((p, i) => <td key={i} className="mono">{p ? naira(p.amountKobo) : '—'}</td>)}</tr>
          <tr><th>Reference</th><td className="mono">{t.reference}</td>{providers.map((p, i) => <td key={i} className="mono">{p?.providerRef ?? '—'}</td>)}</tr>
          <tr><th>Settled</th><td>—</td>{providers.map((p, i) => <td key={i} className="mono">{p?.settledKobo != null ? naira(p.settledKobo) : 'Not reported'}</td>)}</tr>
        </tbody>
      </table>
    </div>
  );
}

function NextStep({ v, canForce }: { v: View; canForce: boolean }) {
  const { client, user, run } = useApp();
  const t = v.transaction;
  const action = v.assessment.action;
  const pending = v.reversals.find((r) => r.state === 'AWAITING_APPROVAL' || r.state === 'INFO_REQUESTED');
  const mayRequest = !pending && (v.assessment.need === 'REQUIRED' || v.assessment.need === 'UNVERIFIED');
  const mayRecord = t.status === 'FAILED' && t.reversalStatus !== 'COMPLETED';
  const guidance: Record<NextAction, string> = {
    NONE: v.assessment.need === 'COMPLETED' ? 'The customer has been refunded. Nothing else to do.' : 'Nothing to do on this payment.',
    REQUERY: 'The outcome is unconfirmed. Ask the provider before doing anything with the money.',
    REQUEST_REVERSAL: 'Every check passes. Request the reversal and a supervisor will review it.',
    GATHER_EVIDENCE: 'Something is not proven either way. Requery, or record what you confirmed with the other side.',
    AWAIT_APPROVAL: 'A reversal is waiting for a second person.',
    ANSWER_QUESTION: 'The approver asked for more investigation. Answer to send it back.',
    REVIEW_EXCEPTION: 'Our records and the provider disagree. Settle that first.',
  };
  return (
    <section className="actions">
      <h3>Next action: {ACTION[action]}</h3>
      <p>{guidance[action]}</p>
      {action === 'REVIEW_EXCEPTION' && <a href={`#reconciliation/${t.reference}`}>Open the reconciliation exception</a>}

      {pending && (
        <>
          <p><strong>{who(pending.requestedBy)}</strong> requested {naira(pending.amountKobo)}: “{pending.reason}”</p>
          {pending.state === 'INFO_REQUESTED' ? (
            <>
              <p className="notice warn">Question: {pending.infoRequest}</p>
              <NoteAction id="answer" label="Your findings" action="Send back for approval" permission="requestReversal" submit={(n) => client.respond(pending.id, n)} />
              <ApprovalForm key={pending.id} id={pending.id} requestedBy={pending.requestedBy} report={v.verification} recordedBy={t.valueRecordedBy} questionOpen />
            </>
          ) : <ApprovalForm key={pending.id} id={pending.id} requestedBy={pending.requestedBy} report={v.verification} recordedBy={t.valueRecordedBy} />}
        </>
      )}

      {mayRequest && (
        <>
          <NoteAction id="reason" label="Why should this be reversed?" placeholder="Provider confirms failure" action={v.assessment.need === 'UNVERIFIED' ? 'Send for approval with unproven checks' : 'Request reversal'} permission="requestReversal" submit={(n) => client.requestReversal(t.id, n)} />
          {v.assessment.need === 'UNVERIFIED' && <p className="muted">A supervisor cannot approve while checks are unproven. Only an operations manager can override, with a written reason.</p>}
          {!can(user.role, 'requestReversal') && <p className="muted">Switch to an operations role to request it.</p>}
        </>
      )}

      <div className="requery">
        {canForce && <Requery reference={t.reference} />}
        {!canForce && <Button permission="requery" kind={action === 'REQUERY' ? 'primary' : undefined} onClick={() => void run(() => client.requery(t.id))}>Requery provider</Button>}
      </div>

      {mayRecord && <Evidence key={t.id} reference={t.reference} open={action === 'GATHER_EVIDENCE'} />}
    </section>
  );
}

export function Requery({ reference }: { reference: string }) {
  const { client, run } = useApp();
  const [scenario, setScenario] = useState<ProviderOutcome | ''>('');
  return (
    <div className="row end">
      <label>Provider answer (simulation)
        <select id="scenario" value={scenario} onChange={(e) => setScenario(e.target.value as ProviderOutcome | '')}>
          <option value="">As scripted</option>
          {OUTCOMES.map((o) => <option key={o} value={o}>{words(o)}</option>)}
        </select>
      </label>
      <Button permission="requery" kind="primary" onClick={() => void run(() => client.requery(reference, scenario || undefined))}>Requery provider</Button>
    </div>
  );
}

function ApprovalForm({ id, requestedBy, report, recordedBy, questionOpen }: {
  id: string; requestedBy: string; report: View['verification']; recordedBy: string | null; questionOpen?: boolean;
}) {
  const { client, user, run } = useApp();
  const [note, setNote] = useState('');
  const [override, setOverride] = useState(false);
  const own = requestedBy === user.id;
  const allowed = can(user.role, 'decideReversal') && !own;
  const conditional = report.outcome === 'CONDITIONAL';
  const manager = can(user.role, 'overrideVerification');
  const approvable = !questionOpen && user.id !== recordedBy && (report.outcome === 'ELIGIBLE' || (conditional && manager && override));
  const decide = (d: 'APPROVE' | 'REJECT' | 'REQUEST_INFO') => void run(() => client.decideReversal(id, d, note, d === 'APPROVE' && conditional && override));
  const why = own ? 'You made this request, so another person must decide it.'
    : !allowed ? 'Switch to the supervisor or manager role to decide.'
    : report.outcome === 'BLOCKED' ? 'Approval is blocked: a critical check fails. Nobody can override it.'
    : user.id === recordedBy ? 'You recorded the evidence, so someone else must approve.'
    : conditional && !manager ? 'Checks are unproven. Request more investigation, or ask an operations manager.'
    : null;
  return (
    <div className="form">
      <label htmlFor={`note-${id}`}>{override ? 'Override reason (required, audited)' : 'Decision note (required to reject or ask a question)'}</label>
      <input id={`note-${id}`} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} disabled={!allowed} />
      {conditional && manager && allowed && !questionOpen && (
        <label className="check"><input id="override" type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} /> Override unproven checks as operations manager</label>
      )}
      <div className="row">
        {!questionOpen && <button type="button" className="primary" disabled={!allowed || !approvable} onClick={() => decide('APPROVE')}>{override && conditional ? 'Approve with override' : 'Approve'}</button>}
        <button type="button" disabled={!allowed} onClick={() => decide('REJECT')}>Reject</button>
        {!questionOpen && <button type="button" disabled={!allowed} onClick={() => decide('REQUEST_INFO')}>Request further investigation</button>}
      </div>
      {why && <p className="muted">{why}</p>}
    </div>
  );
}

function Evidence({ reference, open }: { reference: string; open: boolean }) {
  const { client, run } = useApp();
  const [value, setValue] = useState<ValueStatus>('NOT_RECEIVED');
  const [delivered, setDelivered] = useState('');
  const [note, setNote] = useState('');
  return (
    <details open={open}>
      <summary>Record evidence</summary>
      <div className="form">
        <label>What did you confirm?
          <select id="value" value={value} onChange={(e) => setValue(e.target.value as ValueStatus)}>
            <option value="NOT_RECEIVED">Value was not received</option>
            <option value="RECEIVED">Value was received</option>
            <option value="PARTIAL">Value was partly delivered</option>
          </select>
        </label>
        {value === 'PARTIAL' && <label>Amount delivered (₦)<input id="delivered" type="number" min="1" value={delivered} onChange={(e) => setDelivered(e.target.value)} /></label>}
        <label>Source of evidence<input id="evidence" value={note} maxLength={500} placeholder="Beneficiary bank email, ATM journal …" onChange={(e) => setNote(e.target.value)} /></label>
        <Button permission="recordEvidence" onClick={() => void run(() => client.evidence(reference, value, note, value === 'PARTIAL' ? Math.round(Number(delivered) * 100) : undefined)).then((ok) => ok && setNote(''))}>Save evidence</Button>
      </div>
    </details>
  );
}
