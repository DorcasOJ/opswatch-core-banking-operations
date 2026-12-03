// All state changes go through this class, in the API server and in the browser demo alike.
import { MINUTE, THRESHOLDS, can, classifyMismatch, reversalBlocker, reversalDueAt, type Permission } from './rules.ts';
import type { Query, Store } from './store.ts';
import type {
  Alert, AlertType, AuditEntry, ReconException, Resolution, Reversal, Severity, Transaction, TxnEvent,
  TxnStatus, TxnType, User,
} from './types.ts';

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
  search?: string;
  limit?: number;
  offset?: number;
}

export type ServiceState = 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'UNKNOWN';

const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);
const median = (values: number[]) => {
  if (!values.length) return null;
  const v = [...values].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid]! : (v[mid - 1]! + v[mid]!) / 2;
};

export class OpsService {
  store: Store;
  clock: () => number;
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

  private async providerFor(s: Store, reference: string) {
    return (await s.list('providerRecords', { where: { reference }, limit: 1 }))[0];
  }

  // ---------- Transaction monitoring and investigation ----------

  async listTransactions(f: TxnFilter = {}) {
    const query: Query<Transaction> = {
      where: { status: f.status, type: f.type },
      search: f.search ? { columns: ['reference', 'accountRef'], term: f.search } : undefined,
    };
    const items = await this.store.list('transactions', {
      ...query,
      orderBy: { column: 'createdAt', dir: 'desc' },
      limit: Math.min(Math.max(f.limit ?? 25, 1), 100),
      offset: Math.max(f.offset ?? 0, 0),
    });
    return { items, total: await this.store.count('transactions', query) };
  }

  async investigate(id: string) {
    const transaction = await this.mustGet(this.store, 'transactions', id);
    const where = { transactionId: id };
    const [events, apiCalls, reversals, provider, exceptions] = await Promise.all([
      this.store.list('txnEvents', { where, orderBy: { column: 'at', dir: 'asc' } }),
      this.store.list('apiCalls', { where, orderBy: { column: 'at', dir: 'asc' } }),
      this.store.list('reversals', { where, orderBy: { column: 'requestedAt', dir: 'asc' } }),
      this.providerFor(this.store, transaction.reference),
      this.store.list('reconExceptions', { where: { reference: transaction.reference }, orderBy: { column: 'createdAt', dir: 'asc' } }),
    ]);
    const owesCustomer = transaction.status === 'FAILED' && transaction.customerDebited && transaction.reversalStatus !== 'COMPLETED';
    return {
      transaction, events, apiCalls, reversals, provider: provider ?? null, exceptions,
      reversalBlocker: reversalBlocker(transaction, provider),
      reversalDueAt: owesCustomer ? reversalDueAt(transaction) : null,
    };
  }

  /** Ask the provider for the latest status. Only a definite answer changes a pending transaction. */
  async requery(user: User, id: string) {
    this.require(user, 'requery');
    const message = await this.store.transaction(async (s) => {
      const t = await this.mustGet(s, 'transactions', id);
      if (t.status !== 'PENDING') throw new OpsError(409, 'NOT_PENDING', 'Only pending transactions can be requeried.');
      const p = await this.providerFor(s, t.reference);
      await s.insert('apiCalls', {
        id: this.id(), transactionId: id, service: t.provider, method: 'GET',
        endpoint: `/v1/payments/${t.reference}/status`, httpStatus: p ? 200 : 404,
        responseCode: p ? (p.status === 'SUCCESSFUL' ? '00' : p.status === 'FAILED' ? 'F96' : 'P09') : null,
        latencyMs: 420, at: this.now(),
        responseBody: p ? { providerRef: p.providerRef, status: p.status } : { error: 'record_not_found' },
        error: p ? null : 'Provider has no record yet',
      });
      if (!p || p.status === 'PENDING') {
        const note = p ? 'Provider still reports pending.' : 'Provider has no record of this transaction.';
        await this.event(s, { transactionId: id, kind: 'API', fromStatus: null, toStatus: null, message: `Requery: ${note}`, actor: user.id });
        await this.audit(s, user, 'TRANSACTION_REQUERIED', 'transaction', t.reference, { status: t.status }, { status: t.status }, note);
        return `${note} No change made.`;
      }
      const patch: Partial<Transaction> = {
        status: p.status,
        updatedAt: this.now(),
        failureCode: p.status === 'FAILED' ? 'F96' : null,
        failureReason: p.status === 'FAILED' ? 'Provider confirmed failure on requery' : null,
        reversalStatus: p.status === 'FAILED' && t.customerDebited ? 'REQUIRED' : 'NOT_REQUIRED',
      };
      await s.update('transactions', id, patch);
      await this.event(s, { transactionId: id, kind: 'STATUS', fromStatus: t.status, toStatus: p.status, message: 'Status confirmed by provider requery', actor: user.id });
      await this.audit(s, user, 'TRANSACTION_REQUERIED', 'transaction', t.reference,
        { status: t.status, reversalStatus: t.reversalStatus }, { status: patch.status, reversalStatus: patch.reversalStatus });
      return `Provider confirmed ${p.status}.`;
    });
    await this.refresh();
    return { message };
  }

  // ---------- Reversals (maker-checker) ----------

  async requestReversal(user: User, transactionId: string, reason: string) {
    this.require(user, 'requestReversal');
    const text = this.requireText(reason, 'Reason');
    const reversal = await this.store.transaction(async (s) => {
      const t = await this.mustGet(s, 'transactions', transactionId);
      const blocker = reversalBlocker(t, await this.providerFor(s, t.reference));
      if (blocker) throw new OpsError(409, 'REVERSAL_BLOCKED', blocker);
      const r: Reversal = {
        id: this.id(), transactionId, state: 'AWAITING_APPROVAL', reason: text,
        requestedBy: user.id, requestedAt: this.now(), decidedBy: null, decidedAt: null,
      };
      await s.insert('reversals', r);
      await s.update('transactions', transactionId, { reversalStatus: 'AWAITING_APPROVAL' });
      await this.event(s, { transactionId, kind: 'REVERSAL', fromStatus: null, toStatus: null, message: `Reversal requested: ${text}`, actor: user.id });
      await this.audit(s, user, 'REVERSAL_REQUESTED', 'transaction', t.reference,
        { reversalStatus: t.reversalStatus }, { reversalStatus: 'AWAITING_APPROVAL' }, text);
      return r;
    });
    await this.refresh();
    return reversal;
  }

  async decideReversal(user: User, reversalId: string, approve: boolean, note?: string) {
    this.require(user, 'decideReversal');
    const reason = approve ? (note?.trim() || null) : this.requireText(note, 'Rejection reason');
    await this.store.transaction(async (s) => {
      const r = await this.mustGet(s, 'reversals', reversalId);
      if (r.state !== 'AWAITING_APPROVAL') throw new OpsError(409, 'ALREADY_DECIDED', 'This reversal has already been decided.');
      if (r.requestedBy === user.id) throw new OpsError(403, 'FOUR_EYES', 'You cannot approve or reject your own request.');
      const t = await this.mustGet(s, 'transactions', r.transactionId);
      if (approve) {
        // Re-check the facts: they may have changed since the request was made.
        const blocker = reversalBlocker({ ...t, reversalStatus: 'REQUIRED' }, await this.providerFor(s, t.reference));
        if (blocker) throw new OpsError(409, 'REVERSAL_BLOCKED', blocker);
      }
      const next = approve ? 'COMPLETED' : 'REQUIRED';
      await s.update('reversals', r.id, { state: approve ? 'COMPLETED' : 'REJECTED', decidedBy: user.id, decidedAt: this.now() });
      await s.update('transactions', t.id, { reversalStatus: next });
      await this.event(s, {
        transactionId: t.id, kind: 'REVERSAL', fromStatus: null, toStatus: null,
        message: approve ? 'Reversal approved and posted to the customer account (simulated)' : `Reversal rejected: ${reason}`, actor: user.id,
      });
      await this.audit(s, user, approve ? 'REVERSAL_APPROVED' : 'REVERSAL_REJECTED', 'transaction', t.reference,
        { reversalStatus: t.reversalStatus }, { reversalStatus: next }, reason);
    });
    await this.refresh();
    return { message: approve ? 'Reversal completed.' : 'Reversal rejected.' };
  }

  // ---------- Reconciliation ----------

  async runReconciliation() {
    return this.store.transaction(async (s) => {
      // Sequential on purpose: one database connection serves the whole transaction.
      const txns = await s.list('transactions');
      const provider = await s.list('providerRecords');
      const exceptions = await s.list('reconExceptions');
      const internal = new Map(txns.map((t) => [t.reference, t]));
      const external = new Map(provider.map((p) => [p.reference, p]));
      const refs = new Set([...internal.keys(), ...external.keys()]);
      let created = 0;
      let cleared = 0;
      for (const reference of refs) {
        const t = internal.get(reference);
        const p = external.get(reference);
        const type = classifyMismatch(t, p, this.clock());
        const history = exceptions.filter((e) => e.reference === reference);
        let open = history.find((e) => e.state !== 'RESOLVED');
        if (open && open.type !== type) {
          await s.update('reconExceptions', open.id, { state: 'RESOLVED', decidedBy: SYSTEM.id, resolvedAt: this.now() });
          await this.audit(s, SYSTEM, 'EXCEPTION_AUTO_CLEARED', 'exception', reference, { state: open.state }, { state: 'RESOLVED' }, 'Mismatch no longer present');
          open = undefined;
          cleared++;
        }
        // A reviewer who closed a difference with a note should not see it raised again.
        const accepted = history.some((e) => e.type === type && e.proposedResolution === 'CLOSE_WITH_NOTE' && e.state === 'RESOLVED');
        if (type && !open && !accepted) {
          const row: ReconException = {
            id: this.id(), reference, type, state: 'OPEN',
            internalStatus: t?.status ?? null, providerStatus: p?.status ?? null,
            internalAmountKobo: t?.amountKobo ?? null, providerAmountKobo: p?.amountKobo ?? null,
            proposedResolution: null, proposalNote: null, proposedBy: null, decidedBy: null,
            createdAt: this.now(), resolvedAt: null,
          };
          await s.insert('reconExceptions', row);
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
      exceptions: [...unresolved, ...exceptions.filter((e) => e.state === 'RESOLVED').reverse()],
      transactionIds: Object.fromEntries(
        txns.filter((t) => exceptions.some((e) => e.reference === t.reference)).map((t) => [t.reference, t.id]),
      ) as Record<string, string>,
    };
  }

  async proposeResolution(user: User, exceptionId: string, resolution: Resolution, note: string) {
    this.require(user, 'proposeResolution');
    const text = this.requireText(note, 'Note');
    if (!['ACCEPT_PROVIDER_STATUS', 'ESCALATE_TO_PROVIDER', 'CLOSE_WITH_NOTE'].includes(resolution)) {
      throw new OpsError(400, 'BAD_RESOLUTION', 'Unknown resolution.');
    }
    await this.store.transaction(async (s) => {
      const e = await this.mustGet(s, 'reconExceptions', exceptionId);
      if (e.state !== 'OPEN' && e.state !== 'ESCALATED') {
        throw new OpsError(409, 'NOT_OPEN', 'This exception is not open for a proposal.');
      }
      if (resolution === 'ACCEPT_PROVIDER_STATUS' && (e.type !== 'STATUS_MISMATCH' || e.providerStatus === 'PENDING')) {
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
    const reason = approve ? (note?.trim() || null) : this.requireText(note, 'Rejection reason');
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
    const t = (await s.list('transactions', { where: { reference: e.reference }, limit: 1 }))[0];
    const p = await this.providerFor(s, e.reference);
    if (!t || !p || p.status !== e.providerStatus) {
      throw new OpsError(409, 'STALE_PROPOSAL', 'The records have changed since this proposal. Reject it and review again.');
    }
    await this.mustGet(s, 'transactions', t.id); // lock the row
    if (p.status === 'SUCCESSFUL' && t.reversalStatus === 'COMPLETED') {
      throw new OpsError(409, 'ALREADY_REVERSED', 'The customer has already been refunded. Escalate to the provider instead.');
    }
    const owes = p.status === 'FAILED' && t.customerDebited;
    const reversalStatus = t.reversalStatus === 'COMPLETED' ? 'COMPLETED' : owes ? 'REQUIRED' : 'NOT_REQUIRED';
    if (p.status === 'SUCCESSFUL') {
      for (const r of await s.list('reversals', { where: { transactionId: t.id, state: 'AWAITING_APPROVAL' } })) {
        await s.update('reversals', r.id, { state: 'REJECTED', decidedBy: user.id, decidedAt: this.now() });
        await this.audit(s, user, 'REVERSAL_REJECTED', 'transaction', t.reference,
          { reversalStatus: t.reversalStatus }, { reversalStatus }, 'Provider status SUCCESSFUL accepted');
      }
    }
    await s.update('transactions', t.id, {
      status: p.status, updatedAt: this.now(), reversalStatus,
      failureCode: p.status === 'FAILED' ? 'RECON' : null,
      failureReason: p.status === 'FAILED' ? 'Provider reports failure (reconciliation)' : null,
    });
    await this.event(s, { transactionId: t.id, kind: 'STATUS', fromStatus: t.status, toStatus: p.status, message: 'Status corrected from provider record after approval', actor: user.id });
    await this.audit(s, user, 'TRANSACTION_STATUS_CORRECTED', 'transaction', t.reference,
      { status: t.status, reversalStatus: t.reversalStatus }, { status: p.status, reversalStatus }, e.proposalNote);
  }

  // ---------- API health ----------

  async apiHealth() {
    const samples = await this.store.list('healthSamples', {
      since: { column: 'at', value: this.since(24 * 60) }, orderBy: { column: 'at', dir: 'asc' },
    });
    const windowStart = this.since(THRESHOLDS.healthWindowMin);
    const names = [...new Set(samples.map((x) => x.service))].sort();
    const services = names.map((service) => {
      const all = samples.filter((x) => x.service === service);
      const recent = all.filter((x) => x.at >= windowStart);
      const sum = (list: typeof all, k: 'requests' | 'errors') => list.reduce((n, x) => n + x[k], 0);
      const errorRatePct = pct(sum(recent, 'errors'), sum(recent, 'requests'));
      const p95Ms = recent.length ? Math.round(recent.reduce((n, x) => n + x.p95Ms, 0) / recent.length) : 0;
      let state: ServiceState = 'HEALTHY';
      if (!recent.length) state = 'UNKNOWN';
      // If two readings share the latest timestamp, a failing one wins: row order is not guaranteed.
      else if (recent.some((x) => !x.up && x.at === recent.at(-1)!.at)) state = 'DOWN';
      else if (errorRatePct > THRESHOLDS.errorRatePct || p95Ms > THRESHOLDS.p95Ms) state = 'DEGRADED';
      const hours = new Map<string, typeof all>();
      for (const x of all) {
        const key = x.at.slice(0, 13);
        hours.set(key, [...(hours.get(key) ?? []), x]);
      }
      return {
        service, state, errorRatePct, p95Ms,
        uptimePct: Math.round((all.filter((x) => x.up).length / all.length) * 10000) / 100,
        requests24h: sum(all, 'requests'), failed24h: sum(all, 'errors'),
        series: [...hours].map(([hour, list]) => ({
          at: `${hour}:00:00.000Z`,
          errorRatePct: pct(sum(list, 'errors'), sum(list, 'requests')),
          p95Ms: Math.max(...list.map((x) => x.p95Ms)),
        })),
      };
    });
    const calls = await this.store.list('apiCalls', {
      since: { column: 'at', value: this.since(24 * 60) }, orderBy: { column: 'at', dir: 'desc' },
    });
    const failedRequests = calls.filter((c) => c.error || (c.httpStatus ?? 0) >= 500).slice(0, 20);
    return { services, failedRequests };
  }

  /** Demo only: stands in for the monitoring agent that would report service health. */
  async heartbeat() {
    const recent = await this.store.list('healthSamples', { orderBy: { column: 'at', dir: 'desc' }, limit: 100 });
    const latest = new Map<string, (typeof recent)[number]>();
    for (const x of recent) if (!latest.has(x.service)) latest.set(x.service, x);
    for (const x of latest.values()) {
      if (this.clock() - Date.parse(x.at) < 5 * MINUTE) continue;
      // A service that was down comes back healthy; otherwise its last reading carries on.
      const next = x.up ? x : { ...x, up: true, errors: 1, p95Ms: 420 };
      await this.store.insert('healthSamples', { ...next, id: this.id(), at: this.now() });
    }
    await this.refresh();
  }

  // ---------- Alerts ----------

  async refresh() {
    await this.runReconciliation();
    await this.evaluateAlerts();
  }

  async evaluateAlerts() {
    const health = await this.apiHealth();
    return this.store.transaction(async (s) => {
      const wanted = new Map<string, { type: AlertType; severity: Severity; entityId: string; message: string }>();
      const want = (type: AlertType, severity: Severity, entityId: string, message: string) =>
        wanted.set(`${type}:${entityId}`, { type, severity, entityId, message });

      const txns = await s.list('transactions');
      for (const t of txns) {
        if (t.status === 'FAILED' && t.customerDebited && t.reversalStatus !== 'COMPLETED') {
          const overdue = Date.parse(reversalDueAt(t)) < this.clock();
          want('UNREVERSED_FAILURE', overdue ? 'CRITICAL' : 'WARNING', t.reference,
            `${t.reference} failed after debit and is not yet reversed${overdue ? ' (past reversal deadline)' : ''}`);
        }
        if (t.status === 'PENDING' && this.clock() - Date.parse(t.createdAt) > THRESHOLDS.delayedAfterMin * MINUTE) {
          want('DELAYED_TRANSACTION', 'WARNING', t.reference, `${t.reference} has been pending for more than ${THRESHOLDS.delayedAfterMin} minutes`);
        }
      }
      const lastHour = txns.filter((t) => t.createdAt >= this.since(60));
      for (const type of new Set(lastHour.map((t) => t.type))) {
        const group = lastHour.filter((t) => t.type === type);
        const failed = group.filter((t) => t.status === 'FAILED').length;
        if (group.length >= THRESHOLDS.spikeMinVolume && pct(failed, group.length) >= THRESHOLDS.spikeRatePct) {
          want('FAILURE_SPIKE', 'CRITICAL', type, `${failed} of ${group.length} ${type} transactions failed in the last hour`);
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

      const active = (await s.list('alerts')).filter((a) => a.state !== 'RESOLVED');
      for (const a of active) {
        const w = wanted.get(a.dedupeKey);
        if (!w) {
          await s.update('alerts', a.id, { state: 'RESOLVED', resolvedAt: this.now() });
          continue;
        }
        // Escalating severity re-opens the alert so it is notified again.
        const escalated = a.severity === 'WARNING' && w.severity === 'CRITICAL';
        if (a.severity !== w.severity || a.message !== w.message) {
          await s.update('alerts', a.id, {
            severity: w.severity, message: w.message,
            ...(escalated ? { state: 'OPEN' as const, notifiedAt: null, acknowledgedAt: null, acknowledgedBy: null } : {}),
          });
        }
        wanted.delete(a.dedupeKey);
      }
      for (const [dedupeKey, w] of wanted) {
        await s.insert('alerts', {
          id: this.id(), dedupeKey, ...w, state: 'OPEN', createdAt: this.now(),
          acknowledgedBy: null, acknowledgedAt: null, resolvedAt: null, notifiedAt: null,
        });
      }
      return { opened: wanted.size };
    });
  }

  async listAlerts(opts: { includeResolved?: boolean } = {}): Promise<Alert[]> {
    const all = await this.store.list('alerts', { orderBy: { column: 'createdAt', dir: 'desc' } });
    const list = opts.includeResolved ? all : all.filter((a) => a.state !== 'RESOLVED');
    return list.sort((a, b) => Number(b.severity === 'CRITICAL') - Number(a.severity === 'CRITICAL'));
  }

  async acknowledgeAlert(user: User, id: string) {
    this.require(user, 'acknowledgeAlert');
    await this.store.transaction(async (s) => {
      const a = await this.mustGet(s, 'alerts', id);
      if (a.state !== 'OPEN') throw new OpsError(409, 'NOT_OPEN', 'Only open alerts can be acknowledged.');
      await s.update('alerts', id, { state: 'ACKNOWLEDGED', acknowledgedBy: user.id, acknowledgedAt: this.now() });
      await this.audit(s, user, 'ALERT_ACKNOWLEDGED', 'alert', a.entityId, { state: 'OPEN' }, { state: 'ACKNOWLEDGED' });
    });
    return { message: 'Alert acknowledged.' };
  }

  /** Critical alerts that automation (n8n) has not yet sent out. */
  async pendingNotifications() {
    return (await this.listAlerts()).filter((a) => a.severity === 'CRITICAL' && !a.notifiedAt);
  }

  async markNotified(id: string) {
    await this.mustGet(this.store, 'alerts', id);
    await this.store.update('alerts', id, { notifiedAt: this.now() });
    return { message: 'Marked as notified.' };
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
      this.store.list('transactions'), this.store.list('reconExceptions'),
      this.store.list('reversals'), this.store.list('alerts'),
    ]);
    const recent = txns.filter((t) => t.createdAt >= day);
    const minutes = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / MINUTE;
    const byId = new Map(txns.map((t) => [t.id, t]));
    const done = reversals.filter((r) => r.state === 'COMPLETED' && r.decidedAt);
    const onTime = done.filter((r) => {
      const t = byId.get(r.transactionId)!;
      return r.decidedAt! <= reversalDueAt(t);
    }).length;
    const owed = txns.filter((t) => t.status === 'FAILED' && t.customerDebited && t.reversalStatus !== 'COMPLETED');
    const overdue = owed.filter((t) => Date.parse(reversalDueAt(t)) < this.clock()).length;
    const open = exceptions.filter((e) => e.state !== 'RESOLVED');
    const resolveTimes = exceptions.filter((e) => e.resolvedAt && e.decidedBy !== SYSTEM.id).map((e) => minutes(e.createdAt, e.resolvedAt!));
    const ackTimes = alerts.filter((a) => a.acknowledgedAt).map((a) => minutes(a.createdAt, a.acknowledgedAt!));
    return {
      volume24h: recent.length,
      successRatePct: pct(recent.filter((t) => t.status === 'SUCCESSFUL').length, recent.length),
      failed24h: recent.filter((t) => t.status === 'FAILED').length,
      pending: txns.filter((t) => t.status === 'PENDING').length,
      owedCount: owed.length,
      owedKobo: owed.reduce((n, t) => n + t.amountKobo, 0),
      reversalSlaPct: done.length + overdue ? pct(onTime, done.length + overdue) : null,
      openExceptions: open.length,
      oldestExceptionMin: open.length ? Math.round(Math.max(...open.map((e) => minutes(e.createdAt, this.now())))) : null,
      medianResolveMin: median(resolveTimes),
      medianAckMin: median(ackTimes),
      openAlerts: alerts.filter((a) => a.state !== 'RESOLVED').length,
    };
  }

  // ---------- Demo incident ----------

  async simulateIncident(user: User) {
    this.require(user, 'simulate');
    await this.store.transaction(async (s) => {
      const stamp = this.clock().toString(36).toUpperCase();
      for (let i = 0; i < 10; i++) {
        const pending = i >= 7;
        const createdAt = this.since(pending ? 14 : 4);
        const id = this.id();
        const reference = `TXN-SIM-${stamp}-${i + 1}`;
        const amountKobo = (5 + i * 3) * 100_000;
        const failed = !pending;
        const debited = pending || i < 3;
        await s.insert('transactions', {
          id, reference, accountRef: `ACC-****${4100 + i}`, amountKobo, type: 'NIP_TRANSFER',
          status: failed ? 'FAILED' : 'PENDING', customerDebited: debited,
          reversalStatus: failed && debited ? 'REQUIRED' : 'NOT_REQUIRED', provider: 'switch-gateway',
          failureCode: failed ? 'F96' : 'T01', failureReason: failed ? 'Switch processing error' : 'Timed out waiting for switch response',
          createdAt, updatedAt: createdAt,
        });
        await s.insert('providerRecords', {
          id: this.id(), reference, provider: 'switch-gateway', providerRef: `SW-${stamp}-${i + 1}`,
          status: 'FAILED', amountKobo, receivedAt: createdAt,
        });
        await s.insert('apiCalls', {
          id: this.id(), transactionId: id, service: 'switch-gateway', method: 'POST', endpoint: '/v1/payments',
          httpStatus: pending ? 504 : 502, responseCode: pending ? 'T01' : 'F96', latencyMs: pending ? 30000 : 2400,
          at: createdAt, responseBody: { status: pending ? 'TIMEOUT' : 'ERROR' },
          error: pending ? 'Gateway timeout' : 'Bad gateway',
        });
        await s.insert('txnEvents', {
          id: this.id(), transactionId: id, at: createdAt, kind: 'ERROR', fromStatus: 'PENDING', toStatus: failed ? 'FAILED' : null,
          message: pending ? 'Switch did not respond in time; status unconfirmed' : 'Switch returned an error', actor: 'system',
        });
      }
      for (const ago of [10, 5, 0]) {
        await s.insert('healthSamples', {
          id: this.id(), service: 'switch-gateway', at: this.since(ago), requests: 220, errors: 140, p95Ms: 8200, up: ago !== 0,
        });
      }
      await this.audit(s, user, 'INCIDENT_SIMULATED', 'service', 'switch-gateway', null, { transactions: 10 });
    });
    await this.refresh();
    return { message: 'Simulated a switch outage: 10 transfers affected.' };
  }
}
