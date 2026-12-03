// All state changes go through this class, in the API server and in the browser demo alike.
import { CHANNELS, CHANNEL_TYPES, EXCEPTION_GUIDE, SERVICE_CATALOG, SERVICES } from './catalog.ts';
import {
  MINUTE, THRESHOLDS, assess, can, classifyMismatch, lifecycle, owesCustomer, refundAmount, reversalDueAt,
  verifyReversal, type Evidence, type NextAction, type Permission,
} from './rules.ts';
import { RESPONSE, SCENARIOS, defaultSettings, generate, type Generated, type Random } from './simulator.ts';
import type { Query, Store } from './store.ts';
import type {
  Alert, AlertType, ApiCall, AuditEntry, HealthSample, Notification, NotificationStage, ProviderOutcome,
  ProviderRecord, ReconException, Resolution, Reversal, Severity, SimSettings, Transaction, TxnEvent, TxnStatus,
  TxnType, User, ValueStatus,
} from './types.ts';
import { findUser } from './users.ts';

export class OpsError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const SYSTEM = { id: 'system', role: 'SYSTEM' as const };
type Actor = User | typeof SYSTEM;

export interface TxnFilter {
  status?: TxnStatus;
  type?: TxnType;
  /** A specific next action, or ANY for everything that needs one. */
  action?: NextAction | 'ANY';
  search?: string;
  limit?: number;
  offset?: number;
}

export type ServiceState = 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'UNKNOWN';
export interface Incident { start: string; end: string | null; worstErrorPct: number; worstP95Ms: number; down: boolean; affected: number }
export type ReversalDecision = 'APPROVE' | 'REJECT' | 'REQUEST_INFO';

export const OUTCOMES: ProviderOutcome[] = ['SUCCESSFUL', 'FAILED', 'PENDING', 'NOT_FOUND', 'TIMEOUT'];
const RESOLUTIONS: Resolution[] = ['ACCEPT_PROVIDER_STATUS', 'ESCALATE_TO_PROVIDER', 'CLOSE_WITH_NOTE'];
const ESCALATION: Record<NotificationStage, string> = {
  RAISED: 'Operations team', ACK_OVERDUE: 'Operations supervisor', RESOLVE_OVERDUE: 'Operations manager', RESOLVED: 'Operations team',
};
const HEALTHY_READING = { errorPct: 0.5, p95Ms: 420, up: true };
/** Keeps the browser demo and the prototype database responsive. */
const MAX_TRANSACTIONS = 3000;

const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);
const median = (values: number[]) => {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
};
const group = <T>(rows: T[], key: (row: T) => string) => {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(key(row));
    if (list) list.push(row);
    else out.set(key(row), [row]);
  }
  return out;
};
const byArrival = (a: ProviderRecord, b: ProviderRecord) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id);
const snapshot = (t: Transaction) => ({ status: t.status, debitStatus: t.debitStatus, valueStatus: t.valueStatus, reversalStatus: t.reversalStatus });
const closedTypes = (list: ReconException[]) =>
  list.filter((e) => e.state === 'RESOLVED' && e.proposedResolution === 'CLOSE_WITH_NOTE').map((e) => e.type);
const badSample = (x: HealthSample) => !x.up || pct(x.errors, x.requests) > THRESHOLDS.errorRatePct || x.p95Ms > THRESHOLDS.p95Ms;

function lookalikesOf(t: Transaction, all: Transaction[]) {
  return all.filter((o) => o.id !== t.id && o.accountRef === t.accountRef && o.amountKobo === t.amountKobo && o.type === t.type &&
    Math.abs(Date.parse(o.createdAt) - Date.parse(t.createdAt)) <= THRESHOLDS.duplicateWindowMin * MINUTE);
}

export class OpsService {
  store: Store;
  clock: () => number;
  random: Random = Math.random;
  constructor(store: Store, clock: () => number = Date.now) {
    this.store = store;
    this.clock = clock;
  }

  private now() { return new Date(this.clock()).toISOString(); }
  private since(minutes: number) { return new Date(this.clock() - minutes * MINUTE).toISOString(); }
  private id() { return crypto.randomUUID(); }

  private require(user: User, permission: Permission) {
    if (!can(user.role, permission)) {
      throw new OpsError(403, 'FORBIDDEN', `Your role (${user.role}) cannot perform this action.`);
    }
  }

  private requireText(value: string | undefined, field: string): string {
    const text = (value ?? '').trim();
    if (text.length < 5) throw new OpsError(400, 'REASON_REQUIRED', `${field} must be at least 5 characters.`);
    if (text.length > 500) throw new OpsError(400, 'REASON_TOO_LONG', `${field} must be 500 characters or fewer.`);
    return text;
  }

  private async audit(
    s: Store, actor: Actor, action: string, entityType: string, entityId: string,
    before: object | null, after: object | null, reason: string | null = null,
  ) {
    const entry: AuditEntry = {
      id: this.id(), at: this.now(), actorId: actor.id, actorRole: actor.role, action, entityType, entityId,
      before: before as AuditEntry['before'], after: after as AuditEntry['after'], reason,
    };
    await s.insert('auditLog', entry);
  }

  private async event(s: Store, e: Omit<TxnEvent, 'id' | 'at'>) {
    await s.insert('txnEvents', { id: this.id(), at: this.now(), ...e });
  }

  private async mustGet<K extends 'transactions' | 'reversals' | 'reconExceptions' | 'alerts'>(s: Store, table: K, id: string) {
    const row = await s.get(table, id);
    if (!row) throw new OpsError(404, 'NOT_FOUND', 'Record not found.');
    return row;
  }

  /** Accepts an id or a reference, so links can use the reference people know. */
  private async findTxn(s: Store, key: string): Promise<Transaction> {
    const byReference = (await s.list('transactions', { where: { reference: key }, limit: 1 }))[0];
    return byReference ?? this.mustGet(s, 'transactions', key);
  }

  private async providersFor(s: Store, reference: string) {
    return (await s.list('providerRecords', { where: { reference } })).sort(byArrival);
  }

  private async evidence(s: Store, t: Transaction, deciding?: string): Promise<Evidence> {
    const providers = await this.providersFor(s, t.reference);
    const reversals = await s.list('reversals', { where: { transactionId: t.id }, orderBy: { column: 'requestedAt', dir: 'asc' } });
    const sameAccount = await s.list('transactions', { where: { accountRef: t.accountRef } });
    const closed = closedTypes(await s.list('reconExceptions', { where: { reference: t.reference } }));
    return { providers, reversals, lookalikes: lookalikesOf(t, sameAccount), deciding, closed };
  }

  // ---------- Transaction monitoring and investigation ----------

  private async assessed() {
    const [txns, providers, reversals, exceptions] = await Promise.all([
      this.store.list('transactions', { orderBy: { column: 'createdAt', dir: 'desc' } }),
      this.store.list('providerRecords'), this.store.list('reversals'), this.store.list('reconExceptions'),
    ]);
    const byException = group(exceptions, (e) => e.reference);
    const byReference = group(providers.sort(byArrival), (p) => p.reference);
    const byTxn = group(reversals, (r) => r.transactionId);
    const byAccount = group(txns, (t) => t.accountRef);
    return txns.map((t) => ({
      ...t,
      assessment: assess(t, {
        providers: byReference.get(t.reference) ?? [], reversals: byTxn.get(t.id) ?? [],
        lookalikes: lookalikesOf(t, byAccount.get(t.accountRef)!), closed: closedTypes(byException.get(t.reference) ?? []),
      }, this.clock()),
    }));
  }

  async listTransactions(f: TxnFilter = {}) {
    const term = f.search?.trim().toLowerCase();
    const matched = (await this.assessed()).filter((t) =>
      (!f.status || t.status === f.status) && (!f.type || t.type === f.type) &&
      (!f.action || (f.action === 'ANY' ? t.assessment.action !== 'NONE' : t.assessment.action === f.action)) &&
      (!term || t.reference.toLowerCase().includes(term) || t.accountRef.toLowerCase().includes(term)));
    const limit = Math.min(Math.max(f.limit ?? 25, 1), 100);
    const offset = Math.max(f.offset ?? 0, 0);
    return { items: matched.slice(offset, offset + limit), total: matched.length };
  }

  async investigate(key: string) {
    const transaction = await this.findTxn(this.store, key);
    const where = { transactionId: transaction.id };
    const evidence = await this.evidence(this.store, transaction);
    const [events, apiCalls, exceptions, alerts] = await Promise.all([
      this.store.list('txnEvents', { where, orderBy: { column: 'at', dir: 'asc' } }),
      this.store.list('apiCalls', { where, orderBy: { column: 'at', dir: 'asc' } }),
      this.store.list('reconExceptions', { where: { reference: transaction.reference }, orderBy: { column: 'createdAt', dir: 'asc' } }),
      this.store.list('alerts', { where: { entityId: transaction.reference } }),
    ]);
    const live = evidence.reversals.find((r) => r.state === 'AWAITING_APPROVAL' || r.state === 'INFO_REQUESTED');
    const settled = evidence.providers.some((p) => (p.settledKobo ?? 0) > 0);
    return {
      transaction,
      assessment: assess(transaction, evidence, this.clock()),
      verification: verifyReversal(transaction, { ...evidence, deciding: live?.id }, this.clock()),
      lifecycle: lifecycle(transaction, settled),
      providers: evidence.providers,
      reversals: evidence.reversals,
      lookalikes: evidence.lookalikes ?? [],
      events, apiCalls, exceptions,
      alerts: alerts.filter((a) => a.state !== 'RESOLVED'),
      lastRequery: [...apiCalls].reverse().find((c) => c.endpoint.endsWith('/status')) ?? null,
      reversalDueAt: owesCustomer(transaction) ? reversalDueAt(transaction) : null,
      owedKobo: owesCustomer(transaction) ? refundAmount(transaction) : 0,
    };
  }

  /**
   * Ask the provider (and the core ledger) what happened. Only a definite answer changes a pending
   * transaction. A final status is never overwritten here: a disagreement goes to reconciliation.
   */
  async requery(user: User, key: string, scenario?: ProviderOutcome) {
    this.require(user, 'requery');
    if (scenario && !OUTCOMES.includes(scenario)) throw new OpsError(400, 'BAD_SCENARIO', 'Unknown provider scenario.');
    const result = await this.store.transaction(async (s) => {
      const t = await this.mustGet(s, 'transactions', (await this.findTxn(s, key)).id);
      const script = await s.get('simScripts', t.reference);
      const records = await this.providersFor(s, t.reference);
      const outcome: ProviderOutcome = scenario ?? script?.outcome ?? records[0]?.status ?? 'NOT_FOUND';
      const scripted = script && script.outcome === outcome ? script.valueStatus : null;
      const value: ValueStatus = outcome === 'SUCCESSFUL' ? 'RECEIVED'
        : outcome === 'FAILED' ? scripted ?? (t.status === 'FAILED' ? t.valueStatus : 'UNKNOWN') : 'UNKNOWN';
      const providerRef = records[0]?.providerRef ?? (outcome === 'NOT_FOUND' || outcome === 'TIMEOUT' ? null : `PRV-${this.id().slice(0, 8)}`);
      const response = {
        provider: t.provider, reference: t.reference, status: outcome, responseCode: RESPONSE[outcome].code,
        message: RESPONSE[outcome].message, valueStatus: value, providerRef, at: this.now(),
      };
      const call = (service: string, endpoint: string, httpStatus: number, code: string | null, body: object, error: string | null): ApiCall => ({
        id: this.id(), transactionId: t.id, service, method: 'GET', endpoint, httpStatus, responseCode: code,
        latencyMs: httpStatus === 504 ? 30_000 : 420, at: this.now(), responseBody: body as ApiCall['responseBody'], error,
      });
      await s.insert('apiCalls', call(t.provider, `/v1/payments/${t.reference}/status`,
        outcome === 'TIMEOUT' ? 504 : outcome === 'NOT_FOUND' ? 404 : 200, RESPONSE[outcome].code, response,
        outcome === 'TIMEOUT' ? 'Gateway timeout' : null));

      let debit = t.debitStatus;
      if (debit === 'UNKNOWN' && outcome !== 'TIMEOUT') {
        debit = script?.debitStatus ?? 'UNKNOWN';
        await s.insert('apiCalls', call('core-ledger', `/v1/entries/${t.reference}`, 200, '00', { reference: t.reference, debitStatus: debit }, null));
      }

      let message: string;
      const patch: Partial<Transaction> = {};
      if (outcome === 'TIMEOUT') {
        message = 'The provider did not answer. Nothing changed. Try again shortly.';
      } else {
        if (records[0]) await s.update('providerRecords', records[0].id, { status: outcome });
        else if (outcome !== 'NOT_FOUND') {
          await s.insert('providerRecords', { id: this.id(), reference: t.reference, provider: t.provider, providerRef: providerRef!, status: outcome, amountKobo: t.amountKobo, settledKobo: null, receivedAt: this.now() });
        }
        if (debit !== t.debitStatus) patch.debitStatus = debit;
        const final = outcome === 'SUCCESSFUL' || outcome === 'FAILED';
        if (t.status === 'PENDING' && final) {
          Object.assign(patch, {
            status: outcome, valueStatus: value, updatedAt: this.now(),
            failureCode: outcome === 'FAILED' ? response.responseCode : null,
            failureReason: outcome === 'FAILED' ? 'Provider confirmed failure on requery' : null,
          });
          message = `Provider confirmed ${outcome}.`;
        } else if (t.status === 'PENDING') {
          message = outcome === 'PENDING' ? 'Still pending at the provider. Keep monitoring.'
            : 'The provider has no record. Investigate the reconciliation exception before touching money.';
        } else if (outcome === t.status) {
          // Confirmation can add evidence, but never overrides what a person recorded.
          if (t.status === 'FAILED' && value !== 'UNKNOWN' && !t.valueRecordedBy && !(value === 'PARTIAL' && t.deliveredKobo === null)) patch.valueStatus = value;
          message = `Provider confirms ${outcome}.`;
        } else {
          message = `Provider reports ${outcome.replace('_', ' ')}, our record says ${t.status}. Nothing was overwritten; review it in reconciliation.`;
        }
        const next = { ...t, ...patch };
        if (t.reversalStatus === 'REQUIRED' || t.reversalStatus === 'NOT_REQUIRED') {
          const due = next.status === 'FAILED' && next.debitStatus === 'DEBITED' && next.valueStatus !== 'RECEIVED';
          if ((due ? 'REQUIRED' : 'NOT_REQUIRED') !== t.reversalStatus) patch.reversalStatus = due ? 'REQUIRED' : 'NOT_REQUIRED';
        }
        if (Object.keys(patch).length) await s.update('transactions', t.id, patch);
      }
      if (script?.autoAfter) await s.update('simScripts', t.reference, { autoAfter: null });
      const after = { ...t, ...patch };
      await this.event(s, { transactionId: t.id, kind: 'API', fromStatus: null, toStatus: null, message: `Requery: ${outcome.replace('_', ' ')}${response.responseCode ? ` (code ${response.responseCode})` : ''}. ${message}`, actor: user.id });
      if (after.status !== t.status) {
        await this.event(s, { transactionId: t.id, kind: 'STATUS', fromStatus: t.status, toStatus: after.status, message: 'Status confirmed by provider requery', actor: user.id });
      }
      await this.audit(s, user, 'TRANSACTION_REQUERIED', 'transaction', t.reference, snapshot(t), snapshot(after), message);
      return { message, response };
    });
    await this.refresh();
    return result;
  }

  /** A person records proof that value did or did not arrive, for example a beneficiary bank's reply. */
  async recordEvidence(user: User, key: string, valueStatus: ValueStatus, note: string, deliveredKobo?: number) {
    this.require(user, 'recordEvidence');
    const text = this.requireText(note, 'Evidence');
    if (!['RECEIVED', 'NOT_RECEIVED', 'PARTIAL'].includes(valueStatus)) throw new OpsError(400, 'BAD_VALUE_STATUS', 'Choose received, not received or partial.');
    await this.store.transaction(async (s) => {
      const t = await this.mustGet(s, 'transactions', (await this.findTxn(s, key)).id);
      if (t.status !== 'FAILED' || t.reversalStatus === 'COMPLETED') {
        throw new OpsError(409, 'EVIDENCE_NOT_ALLOWED', 'Evidence applies to failed transactions that have not been reversed.');
      }
      const partial = valueStatus === 'PARTIAL';
      if (partial && !(Number.isInteger(deliveredKobo) && deliveredKobo! > 0 && deliveredKobo! < t.amountKobo)) {
        throw new OpsError(400, 'BAD_AMOUNT', 'Enter how much was delivered: more than zero and less than the amount.');
      }
      const patch: Partial<Transaction> = { valueStatus, deliveredKobo: partial ? deliveredKobo! : null, valueRecordedBy: user.id, valueNote: text };
      if (t.reversalStatus !== 'AWAITING_APPROVAL') {
        patch.reversalStatus = valueStatus !== 'RECEIVED' && t.debitStatus === 'DEBITED' ? 'REQUIRED' : 'NOT_REQUIRED';
      }
      await s.update('transactions', t.id, patch);
      await this.event(s, { transactionId: t.id, kind: 'NOTE', fromStatus: null, toStatus: null, message: `Evidence recorded (${valueStatus.replace('_', ' ').toLowerCase()}): ${text}`, actor: user.id });
      await this.audit(s, user, 'EVIDENCE_RECORDED', 'transaction', t.reference, { valueStatus: t.valueStatus }, { valueStatus }, text);
    });
    await this.refresh();
    return { message: 'Evidence recorded and checks rerun.' };
  }

  // ---------- Reversals (verification, then maker-checker) ----------

  async requestReversal(user: User, key: string, reason: string) {
    this.require(user, 'requestReversal');
    const text = this.requireText(reason, 'Reason');
    const reversal = await this.store.transaction(async (s) => {
      const t = await this.mustGet(s, 'transactions', (await this.findTxn(s, key)).id);
      const report = verifyReversal(t, await this.evidence(s, t), this.clock());
      if (report.outcome === 'BLOCKED') throw new OpsError(409, 'REVERSAL_BLOCKED', report.recommendation);
      const r: Reversal = {
        id: this.id(), transactionId: t.id, state: 'AWAITING_APPROVAL', amountKobo: report.amountKobo, reason: text,
        requestedBy: user.id, requestedAt: this.now(), decidedBy: null, decidedAt: null, verification: report,
        infoRequest: null, infoResponse: null, overrideReason: null,
      };
      await s.insert('reversals', r);
      await s.update('transactions', t.id, { reversalStatus: 'AWAITING_APPROVAL' });
      await this.event(s, { transactionId: t.id, kind: 'REVERSAL', fromStatus: null, toStatus: null, message: `Reversal requested: ${text}`, actor: user.id });
      await this.audit(s, user, 'REVERSAL_REQUESTED', 'transaction', t.reference,
        { reversalStatus: t.reversalStatus }, { reversalStatus: 'AWAITING_APPROVAL', verification: report.outcome }, text);
      return r;
    });
    await this.refresh();
    return reversal;
  }

  async respondToQuestion(user: User, reversalId: string, note: string) {
    this.require(user, 'requestReversal');
    const text = this.requireText(note, 'Answer');
    await this.store.transaction(async (s) => {
      const r = await this.mustGet(s, 'reversals', reversalId);
      if (r.state !== 'INFO_REQUESTED') throw new OpsError(409, 'NO_QUESTION', 'No question is waiting for an answer.');
      const t = await this.mustGet(s, 'transactions', r.transactionId);
      const report = verifyReversal(t, await this.evidence(s, t, r.id), this.clock());
      await s.update('reversals', r.id, { state: 'AWAITING_APPROVAL', infoResponse: text, verification: report });
      await this.event(s, { transactionId: t.id, kind: 'REVERSAL', fromStatus: null, toStatus: null, message: `Question answered: ${text}`, actor: user.id });
      await this.audit(s, user, 'REVERSAL_INFO_PROVIDED', 'transaction', t.reference, { state: r.state }, { state: 'AWAITING_APPROVAL' }, text);
    });
    return { message: 'Sent back for approval.' };
  }

  async decideReversal(user: User, reversalId: string, decision: ReversalDecision, note?: string, override = false) {
    this.require(user, 'decideReversal');
    if (!['APPROVE', 'REJECT', 'REQUEST_INFO'].includes(decision)) throw new OpsError(400, 'BAD_DECISION', 'Unknown decision.');
    const reason = decision === 'APPROVE' && !override ? (note?.trim().slice(0, 500) || null)
      : this.requireText(note, decision === 'APPROVE' ? 'Override reason' : decision === 'REJECT' ? 'Rejection reason' : 'Question');
    await this.store.transaction(async (s) => {
      const r = await this.mustGet(s, 'reversals', reversalId);
      const open = r.state === 'AWAITING_APPROVAL' || (r.state === 'INFO_REQUESTED' && decision === 'REJECT');
      if (!open) {
        throw r.state === 'INFO_REQUESTED'
          ? new OpsError(409, 'AWAITING_INFO', 'Waiting for the requester to answer your question.')
          : new OpsError(409, 'ALREADY_DECIDED', 'This reversal has already been decided.');
      }
      if (r.requestedBy === user.id) throw new OpsError(403, 'FOUR_EYES', 'You cannot decide your own request.');
      const t = await this.mustGet(s, 'transactions', r.transactionId);
      const log = (action: string, after: object) => this.audit(s, user, action, 'transaction', t.reference, { reversalStatus: t.reversalStatus, state: r.state }, after, reason);
      const record = (message: string) => this.event(s, { transactionId: t.id, kind: 'REVERSAL', fromStatus: null, toStatus: null, message, actor: user.id });

      if (decision === 'REQUEST_INFO') {
        await s.update('reversals', r.id, { state: 'INFO_REQUESTED', infoRequest: reason, infoResponse: null });
        await record(`More investigation requested: ${reason}`);
        await log('REVERSAL_INFO_REQUESTED', { state: 'INFO_REQUESTED' });
        return;
      }
      if (decision === 'REJECT') {
        const next = t.debitStatus === 'DEBITED' && t.valueStatus !== 'RECEIVED' ? 'REQUIRED' : 'NOT_REQUIRED';
        await s.update('reversals', r.id, { state: 'REJECTED', decidedBy: user.id, decidedAt: this.now() });
        await s.update('transactions', t.id, { reversalStatus: next });
        await record(`Reversal rejected: ${reason}`);
        await log('REVERSAL_REJECTED', { reversalStatus: next });
        return;
      }
      if (t.valueRecordedBy === user.id) {
        throw new OpsError(403, 'FOUR_EYES', 'You recorded the evidence for this payment, so someone else must approve it.');
      }
      // Verify again: facts may have changed since the request was made.
      const report = verifyReversal({ ...t, reversalStatus: 'REQUIRED' }, await this.evidence(s, t, r.id), this.clock());
      if (report.outcome === 'BLOCKED') throw new OpsError(409, 'REVERSAL_BLOCKED', report.recommendation);
      if (report.amountKobo !== r.amountKobo) {
        throw new OpsError(409, 'AMOUNT_CHANGED', 'The refund amount has changed since the request. Reject it and request again.');
      }
      const overriding = report.outcome === 'CONDITIONAL';
      if (overriding && !override) throw new OpsError(409, 'VERIFICATION_INCOMPLETE', report.recommendation);
      if (overriding && !can(user.role, 'overrideVerification')) {
        throw new OpsError(403, 'OVERRIDE_FORBIDDEN', 'Only an operations manager can override incomplete verification.');
      }
      await s.update('reversals', r.id, { state: 'COMPLETED', decidedBy: user.id, decidedAt: this.now(), verification: report, overrideReason: overriding ? reason : null });
      await s.update('transactions', t.id, { reversalStatus: 'COMPLETED' });
      await record(`Reversal ${overriding ? 'approved with override' : 'approved'} and posted to the customer account (simulated)`);
      await log(overriding ? 'REVERSAL_APPROVED_WITH_OVERRIDE' : 'REVERSAL_APPROVED', {
        reversalStatus: 'COMPLETED', amountKobo: r.amountKobo,
        ...(overriding ? { overriddenChecks: report.checks.filter((c) => c.result === 'WARN').map((c) => c.key).join(', ') } : {}),
      });
    });
    await this.refresh();
    return { message: decision === 'APPROVE' ? 'Reversal completed.' : decision === 'REJECT' ? 'Reversal rejected.' : 'Question sent to the requester.' };
  }

  // ---------- Reconciliation ----------

  async runReconciliation() {
    return this.store.transaction(async (s) => {
      // Sequential on purpose: one database connection serves the whole transaction.
      const txns = await s.list('transactions');
      const provider = await s.list('providerRecords');
      const exceptions = await s.list('reconExceptions');
      const internal = new Map(txns.map((t) => [t.reference, t]));
      const external = group(provider.sort(byArrival), (p) => p.reference);
      const history = group(exceptions, (e) => e.reference);
      const refs = new Set([...internal.keys(), ...external.keys()]);
      let created = 0;
      let cleared = 0;
      for (const reference of refs) {
        const t = internal.get(reference);
        const records = external.get(reference) ?? [];
        const p = records.find((x) => x.status !== 'NOT_FOUND');
        const type = classifyMismatch(t, records, this.clock());
        const past = history.get(reference) ?? [];
        let open = past.find((e) => e.state !== 'RESOLVED');
        if (open && open.type !== type) {
          await s.update('reconExceptions', open.id, { state: 'RESOLVED', decidedBy: SYSTEM.id, resolvedAt: this.now() });
          await this.audit(s, SYSTEM, 'EXCEPTION_AUTO_CLEARED', 'exception', reference, { state: open.state }, { state: 'RESOLVED' }, type ? 'Replaced by a different mismatch' : 'Mismatch no longer present');
          open = undefined;
          cleared++;
        }
        const facts = {
          internalStatus: t?.status ?? null, providerStatus: p?.status ?? null,
          internalAmountKobo: t?.amountKobo ?? null, providerAmountKobo: p?.amountKobo ?? null,
        };
        // A proposal waiting for approval keeps the facts it was based on.
        if (open && open.state !== 'AWAITING_APPROVAL' && Object.entries(facts).some(([k, v]) => open![k as keyof typeof facts] !== v)) {
          await s.update('reconExceptions', open.id, facts);
        }
        // A reviewer who closed a difference with a note should not see it raised again.
        const accepted = past.some((e) => e.type === type && e.proposedResolution === 'CLOSE_WITH_NOTE' && e.state === 'RESOLVED');
        if (type && !open && !accepted) {
          await s.insert('reconExceptions', {
            id: this.id(), reference, type, state: 'OPEN', ...facts,
            proposedResolution: null, proposalNote: null, proposedBy: null, decidedBy: null,
            createdAt: this.now(), resolvedAt: null,
          });
          await this.audit(s, SYSTEM, 'EXCEPTION_OPENED', 'exception', reference, null, { type, state: 'OPEN' });
          created++;
        }
      }
      return { compared: refs.size, created, cleared };
    });
  }

  async reconciliation() {
    const [exceptions, txns, provider] = await Promise.all([
      this.store.list('reconExceptions', { orderBy: { column: 'createdAt', dir: 'asc' } }),
      this.store.list('transactions'), this.store.list('providerRecords'),
    ]);
    const compared = new Set([...txns.map((t) => t.reference), ...provider.map((p) => p.reference)]).size;
    const unresolved = exceptions.filter((e) => e.state !== 'RESOLVED');
    return {
      summary: {
        compared,
        mismatched: unresolved.length,
        matchRatePct: pct(compared - unresolved.length, compared),
        awaitingReview: unresolved.filter((e) => e.state === 'AWAITING_APPROVAL').length,
        escalated: unresolved.filter((e) => e.state === 'ESCALATED').length,
      },
      exceptions: [...unresolved, ...exceptions.filter((e) => e.state === 'RESOLVED').reverse().slice(0, 50)],
    };
  }

  /** One exception with everything needed to work it. The key is an exception id or a reference. */
  async exceptionDetail(key: string) {
    const direct = await this.store.get('reconExceptions', key);
    const reference = direct?.reference ?? key;
    const history = await this.store.list('reconExceptions', { where: { reference }, orderBy: { column: 'createdAt', dir: 'desc' } });
    const exception = direct ?? history.find((e) => e.state !== 'RESOLVED') ?? history[0];
    if (!exception) throw new OpsError(404, 'NOT_FOUND', 'No reconciliation exception for this reference.');
    const transaction = (await this.store.list('transactions', { where: { reference }, limit: 1 }))[0] ?? null;
    const providers = await this.providersFor(this.store, reference);
    const assessment = transaction ? assess(transaction, await this.evidence(this.store, transaction), this.clock()) : null;
    const p = providers[0];
    const money = (kobo: number) => `₦${(kobo / 100).toLocaleString('en-NG')}`;
    const difference: Record<ReconException['type'], string> = {
      STATUS_MISMATCH: `We record ${transaction?.status ?? 'nothing'}; the provider reports ${p?.status ?? 'nothing'}.`,
      AMOUNT_MISMATCH: `We record ${transaction ? money(transaction.amountKobo) : 'nothing'}; the provider reports ${p ? money(p.amountKobo) : 'nothing'}.`,
      MISSING_AT_PROVIDER: 'We hold the transaction. The provider has no record of it.',
      MISSING_INTERNALLY: `The provider reports ${p ? money(p.amountKobo) : 'a transaction'} that we have not recorded.`,
      DUPLICATE_RECORD: `The provider reports this reference ${providers.length} times.`,
      SETTLEMENT_MISMATCH: `The settlement report shows ${p?.settledKobo != null ? money(p.settledKobo) : 'nothing'} against a ${transaction?.status.toLowerCase() ?? 'unknown'} payment of ${transaction ? money(transaction.amountKobo) : '—'}.`,
    };
    return {
      exception, transaction, providers, assessment,
      history: history.filter((e) => e.id !== exception.id),
      difference: difference[exception.type],
      guide: EXCEPTION_GUIDE[exception.type],
      ageMin: Math.round((Date.parse(exception.resolvedAt ?? this.now()) - Date.parse(exception.createdAt)) / MINUTE),
    };
  }

  async proposeResolution(user: User, exceptionId: string, resolution: Resolution, note: string) {
    this.require(user, 'proposeResolution');
    const text = this.requireText(note, 'Note');
    if (!RESOLUTIONS.includes(resolution)) throw new OpsError(400, 'BAD_RESOLUTION', 'Unknown resolution.');
    await this.store.transaction(async (s) => {
      const e = await this.mustGet(s, 'reconExceptions', exceptionId);
      if (e.state !== 'OPEN' && e.state !== 'ESCALATED') {
        throw new OpsError(409, 'NOT_OPEN', 'This exception is not open for a proposal.');
      }
      if (resolution === 'ACCEPT_PROVIDER_STATUS' && (e.type !== 'STATUS_MISMATCH' || (e.providerStatus !== 'SUCCESSFUL' && e.providerStatus !== 'FAILED'))) {
        throw new OpsError(409, 'RESOLUTION_NOT_ALLOWED', 'Provider status can only be accepted for a status mismatch with a final provider status.');
      }
      await s.update('reconExceptions', e.id, { state: 'AWAITING_APPROVAL', proposedResolution: resolution, proposalNote: text, proposedBy: user.id });
      await this.audit(s, user, 'RESOLUTION_PROPOSED', 'exception', e.reference,
        { state: e.state }, { state: 'AWAITING_APPROVAL', resolution }, text);
    });
    await this.refresh();
    return { message: 'Sent for supervisor approval.' };
  }

  async decideResolution(user: User, exceptionId: string, approve: boolean, note?: string) {
    this.require(user, 'decideResolution');
    const reason = approve ? (note?.trim().slice(0, 500) || null) : this.requireText(note, 'Rejection reason');
    await this.store.transaction(async (s) => {
      const e = await this.mustGet(s, 'reconExceptions', exceptionId);
      if (e.state !== 'AWAITING_APPROVAL') throw new OpsError(409, 'NOT_AWAITING', 'There is no proposal to decide.');
      if (e.proposedBy === user.id) throw new OpsError(403, 'FOUR_EYES', 'You cannot approve or reject your own proposal.');
      let state: ReconException['state'] = 'OPEN';
      if (approve) {
        state = e.proposedResolution === 'ESCALATE_TO_PROVIDER' ? 'ESCALATED' : 'RESOLVED';
        if (e.proposedResolution === 'ACCEPT_PROVIDER_STATUS') await this.acceptProviderStatus(s, user, e);
      }
      await s.update('reconExceptions', e.id, {
        state, decidedBy: user.id, resolvedAt: state === 'RESOLVED' ? this.now() : null,
        ...(approve ? {} : { proposedResolution: null }),
      });
      await this.audit(s, user, approve ? 'RESOLUTION_APPROVED' : 'RESOLUTION_REJECTED', 'exception', e.reference,
        { state: e.state, resolution: e.proposedResolution }, { state }, reason);
    });
    await this.refresh();
    return { message: approve ? 'Proposal approved.' : 'Proposal rejected.' };
  }

  private async acceptProviderStatus(s: Store, user: User, e: ReconException) {
    const found = (await s.list('transactions', { where: { reference: e.reference }, limit: 1 }))[0];
    const p = (await this.providersFor(s, e.reference))[0];
    if (!found || !p || p.status !== e.providerStatus || (p.status !== 'SUCCESSFUL' && p.status !== 'FAILED')) {
      throw new OpsError(409, 'STALE_PROPOSAL', 'The records have changed since this proposal. Reject it and review again.');
    }
    const t = await this.mustGet(s, 'transactions', found.id); // lock the row
    if (p.status === 'SUCCESSFUL' && t.reversalStatus === 'COMPLETED') {
      throw new OpsError(409, 'ALREADY_REVERSED', 'The customer has already been refunded. Escalate to the provider instead.');
    }
    // Overturning our status also overturns what we assumed about delivery.
    const valueStatus: ValueStatus = p.status === 'SUCCESSFUL' ? 'RECEIVED' : t.valueRecordedBy ? t.valueStatus : 'UNKNOWN';
    const owes = p.status === 'FAILED' && t.debitStatus === 'DEBITED' && valueStatus !== 'RECEIVED';
    const reversalStatus = t.reversalStatus === 'COMPLETED' ? 'COMPLETED' : owes ? 'REQUIRED' : 'NOT_REQUIRED';
    if (p.status === 'SUCCESSFUL') {
      for (const r of await s.list('reversals', { where: { transactionId: t.id } })) {
        if (r.state !== 'AWAITING_APPROVAL' && r.state !== 'INFO_REQUESTED') continue;
        await s.update('reversals', r.id, { state: 'REJECTED', decidedBy: user.id, decidedAt: this.now() });
        await this.audit(s, user, 'REVERSAL_REJECTED', 'transaction', t.reference,
          { reversalStatus: t.reversalStatus }, { reversalStatus }, 'Provider status SUCCESSFUL accepted');
      }
    }
    const patch: Partial<Transaction> = {
      status: p.status, valueStatus, updatedAt: this.now(), reversalStatus,
      failureCode: p.status === 'FAILED' ? 'RECON' : null,
      failureReason: p.status === 'FAILED' ? 'Provider reports failure (reconciliation)' : null,
    };
    await s.update('transactions', t.id, patch);
    await this.event(s, { transactionId: t.id, kind: 'STATUS', fromStatus: t.status, toStatus: p.status, message: 'Status corrected from provider record after approval', actor: user.id });
    await this.audit(s, user, 'TRANSACTION_STATUS_CORRECTED', 'transaction', t.reference, snapshot(t), snapshot({ ...t, ...patch }), e.proposalNote);
  }

  // ---------- API health ----------

  async apiHealth() {
    const [samples, txns, alerts, calls] = await Promise.all([
      this.store.list('healthSamples', { since: { column: 'at', value: this.since(24 * 60) }, orderBy: { column: 'at', dir: 'asc' } }),
      this.store.list('transactions', { since: { column: 'createdAt', value: this.since(24 * 60) }, orderBy: { column: 'createdAt', dir: 'desc' } }),
      this.store.list('alerts', { where: { type: 'API_FAILURE' } }),
      this.store.list('apiCalls', { since: { column: 'at', value: this.since(24 * 60) }, orderBy: { column: 'at', dir: 'desc' } }),
    ]);
    const windowStart = this.since(THRESHOLDS.healthWindowMin);
    const byService = group(samples, (x) => x.service);
    const failed = calls.filter((c) => c.error || (c.httpStatus ?? 0) >= 500);
    const margin = 5 * MINUTE;

    const services = SERVICE_CATALOG.map((info) => {
      const all = byService.get(info.name) ?? [];
      const recent = all.filter((x) => x.at >= windowStart);
      const sum = (list: HealthSample[], k: 'requests' | 'errors') => list.reduce((n, x) => n + x[k], 0);
      // "Now" is the latest reading, so a recovered service shows as healthy at once.
      // If two readings share the latest timestamp, a failing one wins: row order is not guaranteed.
      const latest = recent.filter((x) => x.at === recent.at(-1)!.at);
      const errorRatePct = pct(sum(latest, 'errors'), sum(latest, 'requests'));
      const p95Ms = latest.length ? Math.max(...latest.map((x) => x.p95Ms)) : 0;
      let state: ServiceState = 'HEALTHY';
      if (!recent.length) state = 'UNKNOWN';
      else if (latest.some((x) => !x.up)) state = 'DOWN';
      else if (errorRatePct > THRESHOLDS.errorRatePct || p95Ms > THRESHOLDS.p95Ms) state = 'DEGRADED';

      const through = txns.filter((t) => t.status !== 'SUCCESSFUL' && CHANNELS[t.type].path.includes(info.name));
      const runs: HealthSample[][] = [];
      let open = false;
      for (const x of all) {
        if (!badSample(x)) { open = false; continue; }
        if (open) runs.at(-1)!.push(x);
        else runs.push([x]);
        open = true;
      }
      const affected = new Map<string, Transaction>();
      const incidents: Incident[] = runs.map((run, i) => {
        const ongoing = open && i === runs.length - 1;
        const from = Date.parse(run[0]!.at) - margin;
        const to = ongoing ? this.clock() : Date.parse(run.at(-1)!.at) + margin;
        const hit = through.filter((t) => Date.parse(t.createdAt) >= from && Date.parse(t.createdAt) <= to);
        hit.forEach((t) => affected.set(t.id, t));
        return {
          start: run[0]!.at, end: ongoing ? null : run.at(-1)!.at,
          worstErrorPct: Math.max(...run.map((x) => pct(x.errors, x.requests))), worstP95Ms: Math.max(...run.map((x) => x.p95Ms)),
          down: run.some((x) => !x.up), affected: hit.length,
        };
      }).reverse();

      const hours = group(all, (x) => x.at.slice(0, 13));
      const alert = alerts.find((a) => a.entityId === info.name && a.state !== 'RESOLVED') ?? null;
      return {
        service: info.name, info, state, errorRatePct, p95Ms, alert, incidents,
        availabilityPct: all.length ? Math.round((all.filter((x) => x.up).length / all.length) * 10000) / 100 : 0,
        lastCheckAt: all.at(-1)?.at ?? null,
        lastSuccessAt: [...all].reverse().find((x) => x.up)?.at ?? null,
        requests24h: sum(all, 'requests'), failed24h: sum(all, 'errors'),
        affected: [...affected.values()].slice(0, 25), affectedCount: affected.size,
        failedRequests: failed.filter((c) => c.service === info.name).slice(0, 15),
        series: [...hours].map(([hour, list]) => ({
          at: `${hour}:00:00.000Z`,
          errorRatePct: pct(sum(list, 'errors'), sum(list, 'requests')),
          p95Ms: Math.max(...list.map((x) => x.p95Ms)),
        })),
      };
    });

    const stateOf = new Map(services.map((x) => [x.service, x.state]));
    const rank: Record<ServiceState, number> = { HEALTHY: 0, UNKNOWN: 1, DEGRADED: 2, DOWN: 3 };
    const journeys = CHANNEL_TYPES.map((type) => {
      const path = CHANNELS[type].path.map((service) => ({ service, state: stateOf.get(service)! }));
      const state = path.reduce<ServiceState>((worst, x) => (rank[x.state] > rank[worst] ? x.state : worst), 'HEALTHY');
      return { type, state, path };
    });
    return { services, journeys };
  }

  // ---------- Alerts and escalation ----------

  async refresh() {
    await this.runReconciliation();
    await this.evaluateAlerts();
  }

  private async notify(s: Store, sent: Set<string>, a: { id: string; message: string }, stage: NotificationStage) {
    const id = `${a.id}-${stage}`;
    if (sent.has(id)) return;
    const prefix: Record<NotificationStage, string> = { RAISED: 'CRITICAL', ACK_OVERDUE: 'NOT ACKNOWLEDGED', RESOLVE_OVERDUE: 'STILL UNRESOLVED', RESOLVED: 'RESOLVED' };
    await s.insert('notifications', { id, alertId: a.id, stage, audience: ESCALATION[stage], message: `[${prefix[stage]}] ${a.message}`, createdAt: this.now(), sentAt: null });
    sent.add(id);
  }

  async evaluateAlerts() {
    const health = await this.apiHealth();
    return this.store.transaction(async (s) => {
      const wanted = new Map<string, { type: AlertType; severity: Severity; entityId: string; message: string }>();
      const want = (type: AlertType, severity: Severity, entityId: string, message: string) =>
        wanted.set(`${type}:${entityId}`, { type, severity, entityId, message });

      const txns = await s.list('transactions');
      for (const t of txns) {
        if (owesCustomer(t)) {
          const overdue = Date.parse(reversalDueAt(t)) < this.clock();
          want('UNREVERSED_FAILURE', overdue ? 'CRITICAL' : 'WARNING', t.reference,
            `${t.reference} failed after debit and is not yet reversed${overdue ? ' (past reversal deadline)' : ''}`);
        }
        if (t.status === 'PENDING' && this.clock() - Date.parse(t.createdAt) > THRESHOLDS.delayedAfterMin * MINUTE) {
          want('DELAYED_TRANSACTION', 'WARNING', t.reference, `${t.reference} has been pending for more than ${THRESHOLDS.delayedAfterMin} minutes`);
        }
      }
      const lastHour = txns.filter((t) => t.createdAt >= this.since(60));
      for (const [type, list] of group(lastHour, (t) => t.type)) {
        const failed = list.filter((t) => t.status === 'FAILED').length;
        if (list.length >= THRESHOLDS.spikeMinVolume && pct(failed, list.length) >= THRESHOLDS.spikeRatePct) {
          want('FAILURE_SPIKE', 'CRITICAL', type, `${failed} of ${list.length} ${CHANNELS[type as TxnType].label} payments failed in the last hour`);
        }
      }
      for (const e of await s.list('reconExceptions')) {
        if (e.state !== 'RESOLVED') want('RECON_MISMATCH', 'WARNING', e.reference, `${e.reference}: ${e.type.replaceAll('_', ' ').toLowerCase()}`);
      }
      for (const h of health.services) {
        if (h.state === 'DOWN' || h.state === 'DEGRADED') {
          want('API_FAILURE', h.state === 'DOWN' ? 'CRITICAL' : 'WARNING', h.service,
            `${h.service} is ${h.state.toLowerCase()}: ${h.errorRatePct}% errors, p95 ${h.p95Ms} ms`);
        }
      }

      const sent = new Set((await s.list('notifications')).map((n) => n.id));
      const active = (await s.list('alerts')).filter((a) => a.state !== 'RESOLVED');
      const current: Alert[] = [];
      for (const a of active) {
        const w = wanted.get(a.dedupeKey);
        if (!w) {
          await s.update('alerts', a.id, { state: 'RESOLVED', resolvedAt: this.now() });
          if (sent.has(`${a.id}-RAISED`)) await this.notify(s, sent, a, 'RESOLVED');
          continue;
        }
        // Escalating severity re-opens the alert: someone must look again.
        const escalated = a.severity === 'WARNING' && w.severity === 'CRITICAL';
        const patch: Partial<Alert> = a.severity !== w.severity || a.message !== w.message ? { severity: w.severity, message: w.message } : {};
        if (escalated) Object.assign(patch, { state: 'NEW', criticalSince: this.now(), acknowledgedAt: null, acknowledgedBy: null, ackComment: null });
        if (Object.keys(patch).length) await s.update('alerts', a.id, patch);
        current.push({ ...a, ...patch });
        wanted.delete(a.dedupeKey);
      }
      for (const [dedupeKey, w] of wanted) {
        const alert: Alert = {
          id: this.id(), dedupeKey, ...w, state: 'NEW', createdAt: this.now(),
          criticalSince: w.severity === 'CRITICAL' ? this.now() : null,
          ownerId: null, acknowledgedBy: null, acknowledgedAt: null, ackComment: null, resolvedAt: null,
        };
        await s.insert('alerts', alert);
        current.push(alert);
      }
      for (const a of current) {
        if (a.severity !== 'CRITICAL' || !a.criticalSince) continue;
        const age = (this.clock() - Date.parse(a.criticalSince)) / MINUTE;
        await this.notify(s, sent, a, 'RAISED');
        if (a.state === 'NEW' && age >= THRESHOLDS.ackEscalateMin) await this.notify(s, sent, a, 'ACK_OVERDUE');
        if (age >= THRESHOLDS.resolveEscalateMin) await this.notify(s, sent, a, 'RESOLVE_OVERDUE');
      }
      return { opened: wanted.size };
    });
  }

  async listAlerts(opts: { includeResolved?: boolean } = {}): Promise<Alert[]> {
    const all = await this.store.list('alerts', { orderBy: { column: 'createdAt', dir: 'desc' } });
    const list = opts.includeResolved ? all : all.filter((a) => a.state !== 'RESOLVED');
    const weight = (a: Alert) => Number(a.state !== 'RESOLVED') * 2 + Number(a.severity === 'CRITICAL');
    return list.sort((a, b) => weight(b) - weight(a)).slice(0, 200);
  }

  private owner(id: string): User {
    const user = findUser(id);
    if (!user || !can(user.role, 'acknowledgeAlert')) throw new OpsError(400, 'BAD_OWNER', 'Choose an owner who can work alerts.');
    return user;
  }

  /** Acknowledging means "I have this". It does not resolve the alert and sends no message. */
  async acknowledgeAlert(user: User, id: string, opts: { comment?: string; ownerId?: string } = {}) {
    this.require(user, 'acknowledgeAlert');
    const owner = this.owner(opts.ownerId || user.id);
    const comment = opts.comment?.trim().slice(0, 500) || null;
    await this.store.transaction(async (s) => {
      const a = await this.mustGet(s, 'alerts', id);
      if (a.state !== 'NEW') throw new OpsError(409, 'NOT_NEW', 'Only new alerts can be acknowledged.');
      await s.update('alerts', id, { state: 'ACKNOWLEDGED', acknowledgedBy: user.id, acknowledgedAt: this.now(), ackComment: comment, ownerId: owner.id });
      await this.audit(s, user, 'ALERT_ACKNOWLEDGED', 'alert', a.entityId, { state: 'NEW', owner: a.ownerId }, { state: 'ACKNOWLEDGED', owner: owner.id }, comment);
    });
    return { message: `Acknowledged. ${owner.name} owns it until the problem clears.` };
  }

  async assignAlert(user: User, id: string, ownerId: string) {
    this.require(user, 'acknowledgeAlert');
    const owner = this.owner(ownerId);
    await this.store.transaction(async (s) => {
      const a = await this.mustGet(s, 'alerts', id);
      if (a.state === 'RESOLVED') throw new OpsError(409, 'RESOLVED', 'This alert is already resolved.');
      await s.update('alerts', id, { ownerId: owner.id });
      await this.audit(s, user, 'ALERT_ASSIGNED', 'alert', a.entityId, { owner: a.ownerId }, { owner: owner.id });
    });
    return { message: `Assigned to ${owner.name}.` };
  }

  async listNotifications(limit = 40): Promise<Notification[]> {
    return this.store.list('notifications', { orderBy: { column: 'createdAt', dir: 'desc' }, limit });
  }

  /** Messages automation (n8n) still has to send. Outdated escalations are left out. */
  async pendingNotifications(): Promise<Notification[]> {
    const [all, alerts] = await Promise.all([
      this.store.list('notifications', { orderBy: { column: 'createdAt', dir: 'asc' } }), this.store.list('alerts'),
    ]);
    const state = new Map(alerts.map((a) => [a.id, a.state]));
    return all.filter((n) => !n.sentAt && (n.stage === 'RESOLVED' || (state.get(n.alertId) !== 'RESOLVED' && (n.stage !== 'ACK_OVERDUE' || state.get(n.alertId) === 'NEW')))).slice(0, 25);
  }

  async markSent(id: string) {
    if (!(await this.store.get('notifications', id))) throw new OpsError(404, 'NOT_FOUND', 'Record not found.');
    await this.store.update('notifications', id, { sentAt: this.now() });
    return { message: 'Marked as sent.' };
  }

  // ---------- Audit and metrics ----------

  async listAudit(user: User, f: { entityId?: string; actorId?: string; limit?: number } = {}) {
    this.require(user, 'viewAudit');
    return this.store.list('auditLog', {
      where: { entityId: f.entityId, actorId: f.actorId },
      orderBy: { column: 'at', dir: 'desc' }, limit: Math.min(Math.max(f.limit ?? 100, 1), 500),
    });
  }

  async metrics() {
    const day = this.since(24 * 60);
    const [txns, exceptions, reversals, alerts] = await Promise.all([
      this.assessed(), this.store.list('reconExceptions'), this.store.list('reversals'), this.store.list('alerts'),
    ]);
    const recent = txns.filter((t) => t.createdAt >= day);
    const minutes = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / MINUTE;
    const byId = new Map(txns.map((t) => [t.id, t]));
    const done = reversals.filter((r) => r.state === 'COMPLETED' && r.decidedAt && byId.has(r.transactionId));
    const onTime = done.filter((r) => r.decidedAt! <= reversalDueAt(byId.get(r.transactionId)!)).length;
    const owed = txns.filter(owesCustomer);
    const overdue = owed.filter((t) => Date.parse(reversalDueAt(t)) < this.clock()).length;
    const open = exceptions.filter((e) => e.state !== 'RESOLVED');
    const resolveTimes = exceptions.filter((e) => e.resolvedAt && e.decidedBy !== SYSTEM.id).map((e) => minutes(e.createdAt, e.resolvedAt!));
    const ackTimes = alerts.filter((a) => a.acknowledgedAt).map((a) => minutes(a.createdAt, a.acknowledgedAt!));
    const sum = (list: Transaction[]) => list.reduce((n, t) => n + refundAmount(t), 0);
    const success = (list: Transaction[]) => pct(list.filter((t) => t.status === 'SUCCESSFUL').length, list.length);
    return {
      volume24h: recent.length,
      successRatePct: success(recent),
      failed24h: recent.filter((t) => t.status === 'FAILED').length,
      pending: txns.filter((t) => t.status === 'PENDING').length,
      needsAction: txns.filter((t) => t.assessment.action !== 'NONE').length,
      owedCount: owed.length,
      owedKobo: sum(owed),
      reversalSlaPct: done.length + overdue ? pct(onTime, done.length + overdue) : null,
      openExceptions: open.length,
      oldestExceptionMin: open.length ? Math.round(Math.max(...open.map((e) => minutes(e.createdAt, this.now())))) : null,
      medianResolveMin: median(resolveTimes),
      medianAckMin: median(ackTimes),
      openAlerts: alerts.filter((a) => a.state !== 'RESOLVED').length,
      channels: CHANNEL_TYPES.map((type) => {
        const list = recent.filter((t) => t.type === type);
        return {
          type, volume: list.length, successRatePct: success(list),
          pending: list.filter((t) => t.status === 'PENDING').length,
          needsAction: txns.filter((t) => t.type === type && t.assessment.action !== 'NONE').length,
          owedKobo: sum(owed.filter((t) => t.type === type)),
        };
      }),
    };
  }

  // ---------- Simulation ----------

  async simulator(): Promise<SimSettings> {
    return (await this.store.get('simSettings', 'sim')) ?? defaultSettings(this.clock());
  }

  private async saveGenerated(s: Store, g: Generated) {
    await s.insert('transactions', g.transaction);
    for (const e of g.events) await s.insert('txnEvents', e);
    await s.insert('apiCalls', g.apiCall);
    for (const p of g.providerRecords) await s.insert('providerRecords', p);
    await s.insert('simScripts', g.script);
  }

  private make(settings: SimSettings, at: number) {
    const key = this.id().replaceAll('-', '');
    return generate({ settings, random: this.random, key, reference: `TXN-S${key.slice(0, 8).toUpperCase()}`, at });
  }

  private async sample(s: Store, service: string, health: { errorPct: number; p95Ms: number; up: boolean }) {
    const requests = 100 + Math.floor(this.random() * 150);
    await s.insert('healthSamples', { id: this.id(), service, at: this.now(), requests, errors: Math.round((requests * health.errorPct) / 100), p95Ms: health.p95Ms, up: health.up });
  }

  async updateSimulator(user: User, patch: Partial<SimSettings>) {
    this.require(user, 'simulate');
    const bad = (message: string) => new OpsError(400, 'BAD_SETTINGS', message);
    await this.store.transaction(async (s) => {
      const stored = await s.get('simSettings', 'sim');
      const before = stored ?? defaultSettings(this.clock());
      if (patch.scenario !== undefined && !Object.hasOwn(SCENARIOS, patch.scenario)) throw bad('Unknown scenario.');
      const changed = patch.scenario !== undefined && patch.scenario !== before.scenario;
      const next: SimSettings = { ...before, ...(changed ? SCENARIOS[patch.scenario!].rates : {}) };
      const keys = ['enabled', 'scenario', 'incidentService', 'perMinute', 'minNaira', 'maxNaira', 'channels', 'successPct', 'failedPct', 'pendingPct', 'timeoutPct', 'autoReversalPct'] as const;
      for (const k of keys) if (patch[k] !== undefined) (next as unknown as Record<string, unknown>)[k] = patch[k];

      const whole = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
      if (typeof next.enabled !== 'boolean') throw bad('Enabled must be true or false.');
      if (!SERVICES.includes(next.incidentService)) throw bad('Unknown service.');
      if (!whole(next.perMinute, 1, 20)) throw bad('Transactions per minute must be between 1 and 20.');
      if (!whole(next.minNaira, 100, 10_000_000) || !whole(next.maxNaira, 100, 10_000_000) || next.minNaira > next.maxNaira) throw bad('Amounts must be between ₦100 and ₦10,000,000, lowest first.');
      if (!Array.isArray(next.channels) || !next.channels.length || next.channels.some((c) => !CHANNEL_TYPES.includes(c))) throw bad('Choose at least one payment type.');
      const mix = [next.successPct, next.failedPct, next.pendingPct, next.timeoutPct];
      if (mix.some((v) => !whole(v, 0, 100)) || mix.reduce((a, b) => a + b, 0) !== 100) throw bad('Success, failed, pending and timeout must add up to 100.');
      if (!whole(next.autoReversalPct, 0, 100)) throw bad('Automatic reversal must be between 0 and 100.');
      next.lastTickAt = this.now();
      if (stored) await s.update('simSettings', 'sim', next);
      else await s.insert('simSettings', next);

      const diff = keys.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(next[k]));
      const only = (x: SimSettings) => Object.fromEntries(diff.map((k) => [k, Array.isArray(x[k]) ? (x[k] as string[]).join(', ') : x[k]]));
      if (diff.length) await this.audit(s, user, 'SIMULATOR_UPDATED', 'simulator', 'sim', only(before), only(next));

      // Show the effect of a new scenario or target straight away.
      if (changed || next.incidentService !== before.incidentService) {
        const health = SCENARIOS[next.scenario].health;
        if (SCENARIOS[before.scenario].health) await this.sample(s, before.incidentService, HEALTHY_READING);
        if (health) await this.sample(s, next.incidentService, health);
        if (next.enabled && next.scenario !== 'NORMAL') {
          const targets = health ? next.channels.filter((c) => CHANNELS[c].path.includes(next.incidentService)) : next.channels;
          // A spike is concentrated on one payment type so that it is large enough to see.
          const spike = next.scenario === 'FAILURE_SPIKE';
          const burst: SimSettings = spike
            ? { ...next, channels: targets.slice(0, 1), successPct: 20, failedPct: 80, pendingPct: 0, timeoutPct: 0 }
            : { ...next, channels: targets };
          for (let i = 0; targets.length && i < (spike ? 24 : 12); i++) {
            await this.saveGenerated(s, this.make(burst, this.clock() - (6 + (i % 18)) * MINUTE));
          }
        }
      }
    });
    await this.refresh();
    return { message: 'Simulation updated.' };
  }

  /** One simulation step: new payments, the core system settling some, and fresh health readings. */
  async tick() {
    const result = await this.store.transaction(async (s) => {
      let settings = await s.get('simSettings', 'sim');
      if (!settings) {
        settings = defaultSettings(this.clock());
        await s.insert('simSettings', settings);
      }
      const scenario = SCENARIOS[settings.scenario];

      const readings = await s.list('healthSamples', { since: { column: 'at', value: this.since(24 * 60) }, orderBy: { column: 'at', dir: 'desc' }, limit: 200 });
      for (const service of SERVICES) {
        const last = readings.find((x) => x.service === service);
        if (last && this.clock() - Date.parse(last.at) < 5 * MINUTE) continue;
        const incident = settings.enabled && scenario.health && settings.incidentService === service ? scenario.health : null;
        await this.sample(s, service, incident ?? HEALTHY_READING);
      }
      if (!settings.enabled) return { created: 0, settled: 0 };

      const elapsed = (this.clock() - Date.parse(settings.lastTickAt)) / MINUTE;
      const due = Math.floor(elapsed * settings.perMinute);
      let created = 0;
      if (due > 0) {
        const room = Math.max(0, MAX_TRANSACTIONS - (await s.count('transactions')));
        for (let i = 0; i < Math.min(due, 15, room); i++, created++) {
          const g = this.make(settings, this.clock() - 3000);
          // Provider and settlement reports arrive later, so date disagreements past the grace period.
          const differs = g.providerRecords.length > 1 || g.providerRecords.some((p) => p.status !== g.transaction.status || p.amountKobo !== g.transaction.amountKobo || p.settledKobo !== null);
          if (differs) {
            const back = (x: string) => new Date(Date.parse(x) - (THRESHOLDS.reconGraceMin + 1) * MINUTE).toISOString();
            g.transaction.createdAt = back(g.transaction.createdAt);
            g.transaction.updatedAt = back(g.transaction.updatedAt);
            g.events.forEach((e) => { e.at = back(e.at); });
            g.apiCall.at = back(g.apiCall.at);
            g.providerRecords.forEach((p) => { p.receivedAt = back(p.receivedAt); });
          }
          await this.saveGenerated(s, g);
        }
        // Keep the fraction of a payment not yet generated; drop any long backlog.
        const next = due > 15 ? this.clock() : Date.parse(settings.lastTickAt) + (due / settings.perMinute) * MINUTE;
        await s.update('simSettings', 'sim', { lastTickAt: new Date(next).toISOString() });
      }

      let settled = 0;
      const ready = (await s.list('simScripts')).filter((x) => x.autoAfter && x.autoAfter <= this.now()).slice(0, 20);
      for (const script of ready) {
        await this.settleBySystem(s, script.id, script.outcome, script.valueStatus, script.debitStatus, settings.autoReversalPct);
        settled++;
      }
      return { created, settled };
    });
    await this.refresh();
    return result;
  }

  /** The pretend core system: confirms a pending payment, or auto-reverses one that passes every check. */
  private async settleBySystem(s: Store, reference: string, outcome: ProviderOutcome, value: ValueStatus, debit: Transaction['debitStatus'], autoPct: number) {
    let next: string | null = null;
    const t = (await s.list('transactions', { where: { reference }, limit: 1 }))[0];
    if (t?.status === 'PENDING' && (outcome === 'SUCCESSFUL' || outcome === 'FAILED')) {
      const patch: Partial<Transaction> = {
        status: outcome, valueStatus: value, debitStatus: debit, updatedAt: this.now(),
        reversalStatus: outcome === 'FAILED' && debit === 'DEBITED' && value !== 'RECEIVED' ? 'REQUIRED' : 'NOT_REQUIRED',
        failureCode: outcome === 'FAILED' ? '91' : null, failureReason: outcome === 'FAILED' ? 'Provider confirmed failure' : null,
      };
      await s.update('transactions', t.id, patch);
      for (const p of await this.providersFor(s, reference)) if (p.status === 'PENDING') await s.update('providerRecords', p.id, { status: outcome });
      await this.event(s, { transactionId: t.id, kind: 'STATUS', fromStatus: 'PENDING', toStatus: outcome, message: 'Provider sent the final status', actor: SYSTEM.id });
      if (patch.reversalStatus === 'REQUIRED' && this.random() * 100 < autoPct) next = new Date(this.clock() + MINUTE).toISOString();
    } else if (t && t.reversalStatus === 'REQUIRED') {
      const report = verifyReversal(t, await this.evidence(s, t), this.clock());
      if (report.outcome === 'ELIGIBLE') {
        await s.insert('reversals', { id: this.id(), transactionId: t.id, state: 'COMPLETED', amountKobo: report.amountKobo, reason: 'Automatic reversal after confirmed failure', requestedBy: SYSTEM.id, requestedAt: this.now(), decidedBy: SYSTEM.id, decidedAt: this.now(), verification: report, infoRequest: null, infoResponse: null, overrideReason: null });
        await s.update('transactions', t.id, { reversalStatus: 'COMPLETED' });
        await this.event(s, { transactionId: t.id, kind: 'REVERSAL', fromStatus: null, toStatus: null, message: 'Automatic reversal posted after all checks passed', actor: SYSTEM.id });
        await this.audit(s, SYSTEM, 'REVERSAL_AUTO_POSTED', 'transaction', t.reference, { reversalStatus: t.reversalStatus }, { reversalStatus: 'COMPLETED', amountKobo: report.amountKobo }, 'Every verification check passed');
      }
    }
    await s.update('simScripts', reference, { autoAfter: next });
  }

  /** Instant incident for demos: the transfer switch fails with ten payments caught in it. */
  async simulateIncident(user: User) {
    this.require(user, 'simulate');
    await this.store.transaction(async (s) => {
      const base = { ...defaultSettings(this.clock()), channels: ['NIP_TRANSFER' as const], successPct: 0, autoReversalPct: 0 };
      for (let i = 0; i < 10; i++) {
        const pending = i >= 7;
        const g = this.make({ ...base, failedPct: pending ? 0 : 100, pendingPct: 0, timeoutPct: pending ? 100 : 0 }, this.clock() - (pending ? 14 : 4) * MINUTE);
        await this.saveGenerated(s, g);
      }
      for (const ago of [10, 5, 0]) {
        await s.insert('healthSamples', { id: this.id(), service: 'switch-gateway', at: this.since(ago), requests: 220, errors: 140, p95Ms: 8200, up: ago !== 0 });
      }
      await this.audit(s, user, 'INCIDENT_SIMULATED', 'service', 'switch-gateway', null, { transactions: 10 });
    });
    await this.refresh();
    return { message: 'Simulated a switch outage: 10 transfers affected.' };
  }
}
