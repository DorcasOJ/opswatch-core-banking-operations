import { useState } from 'react';
import { EXCEPTION_GUIDE } from '../shared/catalog.ts';
import { can } from '../shared/rules.ts';
import type { ExceptionType, ReconException, Resolution } from '../shared/types.ts';
import type { Client } from './client.ts';
import { Requery } from './transactions.tsx';
import { Button, Loaded, Pill, Tile, ago, channel, duration, naira, useApp, useLoad, when, who, words } from './ui.tsx';

const TABS = [['action', 'Needs action'], ['approval', 'Awaiting approval'], ['resolved', 'Resolved']] as const;
const inTab = (tab: string, e: ReconException) => tab === 'approval' ? e.state === 'AWAITING_APPROVAL'
  : tab === 'resolved' ? e.state === 'RESOLVED' : e.state === 'OPEN' || e.state === 'ESCALATED';

export function Reconciliation() {
  const { client } = useApp();
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('action');
  const state = useLoad(() => client.reconciliation());
  const side = (status: string | null, amount: number | null) => status ? <><Pill value={status} /> <span className="mono">{naira(amount!)}</span></> : <span className="muted">No record</span>;
  return (
    <Loaded state={state}>{({ summary, exceptions }) => {
      const shown = exceptions.filter((e) => inTab(tab, e));
      return (
        <>
          <div className="tiles">
            <Tile label="Match rate" value={`${summary.matchRatePct}%`} note={`${summary.compared} references compared`} />
            <Tile label="Mismatches" value={summary.mismatched} note="Unresolved" tone={summary.mismatched ? 'bad' : undefined} />
            <Tile label="Awaiting review" value={summary.awaitingReview} note="Need a supervisor" />
            <Tile label="Escalated" value={summary.escalated} note="With the provider" />
          </div>
          <div className="tabs" role="tablist">
            {TABS.map(([key, label]) => <button type="button" role="tab" aria-selected={tab === key} key={key} onClick={() => setTab(key)}>{label} ({exceptions.filter((e) => inTab(key, e)).length})</button>)}
          </div>
          <div className="scroll">
            <table>
              <thead><tr><th>Reference</th><th>Mismatch</th><th>Internal</th><th>Provider</th><th>State</th><th>Raised</th></tr></thead>
              <tbody>
                {shown.map((e) => (
                  <tr key={e.id}>
                    <td><a className="mono" href={`#reconciliation/${e.state === 'RESOLVED' ? e.id : e.reference}`}>{e.reference}</a></td>
                    <td className="nowrap">{words(e.type)}</td>
                    <td className="nowrap">{side(e.internalStatus, e.internalAmountKobo)}</td>
                    <td className="nowrap">{side(e.providerStatus, e.providerAmountKobo)}</td>
                    <td><Pill value={e.state} /></td>
                    <td className="nowrap">{ago(e.createdAt)}</td>
                  </tr>
                ))}
                {!shown.length && <tr><td colSpan={6} className="muted">Nothing in this queue.</td></tr>}
              </tbody>
            </table>
          </div>
          <details>
            <summary>What each mismatch means</summary>
            <dl className="panel">
              {(Object.keys(EXCEPTION_GUIDE) as ExceptionType[]).map((k) => <div className="pair" key={k}><dt>{words(k)}</dt><dd>{EXCEPTION_GUIDE[k].meaning}</dd></div>)}
            </dl>
          </details>
        </>
      );
    }}</Loaded>
  );
}

export function ExceptionDetail({ reference }: { reference: string }) {
  const { client, user } = useApp();
  const state = useLoad(() => client.exception(reference), [reference]);
  return (
    <>
      <a href="#reconciliation">← Reconciliation</a>
      <Loaded state={state}>{(d) => <Case d={d} key={d.exception.id} showTrail={can(user.role, 'viewAudit')} />}</Loaded>
    </>
  );
}

type Data = Awaited<ReturnType<Client['exception']>>;

function Case({ d, showTrail }: { d: Data; showTrail: boolean }) {
  const { client } = useApp();
  const simulator = useLoad(() => client.simulator(), []);
  const e = d.exception;
  const t = d.transaction;
  const open = e.state !== 'RESOLVED';
  const providers = d.providers.length ? d.providers : [null];
  const owed = d.assessment && ['REQUIRED', 'UNVERIFIED', 'ON_HOLD', 'IN_PROGRESS'].includes(d.assessment.need);
  return (
    <>
      <div className="txnhead">
        <h2 className="mono">{e.reference}</h2>
        <span className="amount">{words(e.type)}</span>
        <Pill value={e.state} />
      </div>
      <p className="muted">{t ? `${channel(t.type)} · ${t.accountRef} · ` : ''}{open ? `Open for ${duration(d.ageMin)}` : `Resolved after ${duration(d.ageMin)}`} · raised {when(e.createdAt)}</p>
      <p className="notice warn"><b>Difference:</b> {d.difference}</p>
      <div className="split">
        <section>
          <h3>Side by side</h3>
          <div className="scroll">
            <table>
              <thead><tr><th></th><th>Internal</th>{providers.map((p, i) => <th key={i}>Provider{providers.length > 1 ? ` record ${i + 1}` : ''}</th>)}</tr></thead>
              <tbody>
                <tr><th>Status</th><td>{t ? <Pill value={t.status} /> : 'No record'}</td>{providers.map((p, i) => <td key={i}>{p ? <Pill value={p.status} /> : 'No record'}</td>)}</tr>
                <tr><th>Amount</th><td className="mono">{t ? naira(t.amountKobo) : '—'}</td>{providers.map((p, i) => <td key={i} className="mono">{p ? naira(p.amountKobo) : '—'}</td>)}</tr>
                <tr><th>Settled</th><td>—</td>{providers.map((p, i) => <td key={i} className="mono">{p?.settledKobo != null ? naira(p.settledKobo) : 'Not reported'}</td>)}</tr>
                <tr><th>Reference</th><td className="mono">{t?.reference ?? '—'}</td>{providers.map((p, i) => <td key={i} className="mono">{p?.providerRef ?? '—'}</td>)}</tr>
              </tbody>
            </table>
          </div>
          <h3>What this means</h3>
          <p>{d.guide.meaning}</p>
          <ol className="checklist">{d.guide.steps.map((s) => <li key={s}>{s}</li>)}</ol>
        </section>
        <section className="actions">
          <h3>Work the exception</h3>
          {t ? (
            <>
              {open && simulator.data && (simulator.data.available ? <Requery reference={t.reference} /> : <RequeryPlain reference={t.reference} />)}
              <div className="row">
                <a href={`#transactions/${t.reference}`}>View transaction</a>
                {owed && <a href={`#transactions/${t.reference}`}>Reversal checks and request</a>}
              </div>
            </>
          ) : <p>There is no internal transaction to requery. Search the ledger and escalate with the provider reference.</p>}
          <Resolve e={e} />
        </section>
      </div>
      {d.history.length > 0 && (
        <section>
          <h3>Earlier exceptions on this reference</h3>
          <ul className="checklist">{d.history.map((h) => <li key={h.id}>{words(h.type)}: {words(h.state).toLowerCase()}, raised {when(h.createdAt)}</li>)}</ul>
        </section>
      )}
      {showTrail && <Trail reference={e.reference} />}
    </>
  );
}

function RequeryPlain({ reference }: { reference: string }) {
  const { client, run } = useApp();
  return <Button permission="requery" kind="primary" onClick={() => void run(() => client.requery(reference))}>Requery provider</Button>;
}

function Trail({ reference }: { reference: string }) {
  const { client } = useApp();
  const state = useLoad(() => client.audit(reference), [reference]);
  return (
    <section>
      <h3>Case history</h3>
      <Loaded state={state}>{(entries) => (
        <ol className="timeline">
          {entries.map((a) => (
            <li key={a.id}><time className="mono">{when(a.at)}</time><span>{words(a.action)}{a.reason ? `: ${a.reason}` : ''}</span><span className="muted">{who(a.actorId)}</span></li>
          ))}
        </ol>
      )}</Loaded>
    </section>
  );
}

function Resolve({ e }: { e: ReconException }) {
  const { client, user, run } = useApp();
  const acceptable = e.type === 'STATUS_MISMATCH' && (e.providerStatus === 'SUCCESSFUL' || e.providerStatus === 'FAILED');
  const [choice, setChoice] = useState<Resolution | ''>('');
  const [note, setNote] = useState('');
  const resolution = choice && (choice !== 'ACCEPT_PROVIDER_STATUS' || acceptable) ? choice : acceptable ? 'ACCEPT_PROVIDER_STATUS' : 'ESCALATE_TO_PROVIDER';
  const own = e.proposedBy === user.id;
  const mayDecide = can(user.role, 'decideResolution') && !own;
  return (
    <div className="form">
      {e.proposedResolution && <p><b>{words(e.proposedResolution)}</b>, proposed by {who(e.proposedBy)}: “{e.proposalNote}”</p>}
      {e.decidedBy && <p className="muted">Decided by {who(e.decidedBy)}{e.resolvedAt ? `, ${when(e.resolvedAt)}` : ''}</p>}
      {(e.state === 'OPEN' || e.state === 'ESCALATED') && (
        <>
          <label htmlFor="resolution">Proposed resolution</label>
          <select id="resolution" value={resolution} onChange={(ev) => setChoice(ev.target.value as Resolution)}>
            {acceptable && <option value="ACCEPT_PROVIDER_STATUS">Accept provider status</option>}
            <option value="ESCALATE_TO_PROVIDER">Escalate to provider</option>
            <option value="CLOSE_WITH_NOTE">Close with note</option>
          </select>
          <label htmlFor="proposal">Evidence or note</label>
          <input id="proposal" value={note} maxLength={500} onChange={(ev) => setNote(ev.target.value)} placeholder="What did you check?" />
          <Button permission="proposeResolution" kind="primary" onClick={() => void run(() => client.propose(e.id, resolution, note)).then((ok) => ok && setNote(''))}>Propose resolution</Button>
        </>
      )}
      {e.state === 'AWAITING_APPROVAL' && (
        <>
          <label htmlFor="decision">Decision note (required to reject)</label>
          <input id="decision" value={note} maxLength={500} disabled={!mayDecide} onChange={(ev) => setNote(ev.target.value)} />
          <div className="row">
            <button type="button" className="primary" disabled={!mayDecide} onClick={() => void run(() => client.decide(e.id, true, note))}>Approve</button>
            <button type="button" disabled={!mayDecide} onClick={() => void run(() => client.decide(e.id, false, note))}>Reject</button>
          </div>
          {!mayDecide && <p className="muted">{own ? 'You made this proposal, so another person must decide it.' : 'Switch to the supervisor or manager role to decide.'}</p>}
        </>
      )}
    </div>
  );
}
