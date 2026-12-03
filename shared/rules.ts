// Business rules as pure functions. Every rule here maps to a requirement in the PRD.
// No AI is involved in any decision about money.
import { CHANNELS } from './catalog.ts';
import { findUser } from './users.ts';
import type {
  ExceptionType, ProviderRecord, Reversal, Role, Transaction, TxnType, VerificationCheck, VerificationReport,
} from './types.ts';

export const MINUTE = 60_000;

export const THRESHOLDS = {
  /** A PENDING transaction older than this raises a delay alert. */
  delayedAfterMin: 10,
  /** Internal and provider records are only compared once a transaction is this old. */
  reconGraceMin: 5,
  /** API health is judged over this trailing window. */
  healthWindowMin: 15,
  errorRatePct: 5,
  p95Ms: 2000,
  /** Failure spike: share of failures per transaction type in the last hour. */
  spikeRatePct: 25,
  spikeMinVolume: 8,
  /** Critical alert escalation. */
  ackEscalateMin: 5,
  resolveEscalateMin: 30,
  /** Same account, amount and channel within this window looks like a retry. */
  duplicateWindowMin: 3,
};

/**
 * Minutes allowed to return money after a failed, debited transaction.
 * NIP: CBN instant payment regulation (2018). ATM: CBN ATM guidelines (March 2026);
 * on-us reversal should be instant, 24h is the ceiling for manual reversal.
 * USSD transfers use the instant-transfer figure by assumption.
 * The other values are internal targets assumed for this prototype.
 */
export const REVERSAL_SLA_MIN: Record<TxnType, number> = {
  NIP_TRANSFER: 10,
  USSD_TRANSFER: 10,
  ATM_ON_US: 24 * 60,
  ATM_NOT_ON_US: 48 * 60,
  POS_PURCHASE: 24 * 60,
  CARD_ONLINE: 24 * 60,
  BILL_PAYMENT: 24 * 60,
  AIRTIME: 24 * 60,
};

export const PERMISSIONS = {
  requery: ['OPS_ANALYST', 'OPS_SUPERVISOR', 'OPS_MANAGER'],
  recordEvidence: ['OPS_ANALYST', 'OPS_SUPERVISOR', 'OPS_MANAGER'],
  requestReversal: ['OPS_ANALYST', 'OPS_SUPERVISOR', 'OPS_MANAGER'],
  decideReversal: ['OPS_SUPERVISOR', 'OPS_MANAGER'],
  overrideVerification: ['OPS_MANAGER'],
  proposeResolution: ['OPS_ANALYST', 'OPS_SUPERVISOR', 'OPS_MANAGER'],
  decideResolution: ['OPS_SUPERVISOR', 'OPS_MANAGER'],
  acknowledgeAlert: ['OPS_ANALYST', 'OPS_SUPERVISOR', 'OPS_MANAGER', 'ENGINEER'],
  viewAudit: ['OPS_SUPERVISOR', 'OPS_MANAGER', 'AUDITOR'],
  simulate: ['OPS_ANALYST', 'OPS_SUPERVISOR', 'OPS_MANAGER', 'ENGINEER'],
} satisfies Record<string, Role[]>;

export type Permission = keyof typeof PERMISSIONS;
export const can = (role: Role, p: Permission): boolean => (PERMISSIONS[p] as Role[]).includes(role);

export function reversalDueAt(t: Transaction): string {
  return new Date(Date.parse(t.updatedAt) + REVERSAL_SLA_MIN[t.type] * MINUTE).toISOString();
}

/** The undelivered part of the payment. */
export const refundAmount = (t: Transaction): number =>
  t.valueStatus === 'PARTIAL' ? t.amountKobo - (t.deliveredKobo ?? 0) : t.amountKobo;

/** A failed payment where our customer is out of pocket. */
export const owesCustomer = (t: Transaction): boolean =>
  t.status === 'FAILED' && t.debitStatus === 'DEBITED' && t.valueStatus !== 'RECEIVED' && t.reversalStatus !== 'COMPLETED';

const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString('en-NG')}`;

export interface Evidence {
  providers: ProviderRecord[];
  reversals: Reversal[];
  /** Other transactions that look like a retry of this one. */
  lookalikes?: Transaction[];
  /** The request being decided, so it is not counted against itself. */
  deciding?: string;
  /** Differences a reviewer has closed with a note, so they no longer ask for action. */
  closed?: ExceptionType[];
}

/** Everything a supervisor needs to know before money goes back. FAIL cannot be overridden. */
export function verifyReversal(t: Transaction, e: Evidence, now: number): VerificationReport {
  const checks: VerificationCheck[] = [];
  const add = (key: string, label: string, result: VerificationCheck['result'], detail: string) =>
    checks.push({ key, label, result, detail });
  const valueLabel = CHANNELS[t.type].valueLabel;
  const provider = e.providers[0];

  add('status', 'Transaction is a confirmed failure', t.status === 'FAILED' ? 'PASS' : 'FAIL',
    t.status === 'FAILED' ? `${t.reference} is recorded as failed.`
      : t.status === 'PENDING' ? 'Outcome unconfirmed. Requery the provider.' : 'Recorded as successful. Resolve any mismatch first.');

  if (!provider || provider.status === 'NOT_FOUND') add('provider', 'Provider confirms failure', 'FAIL', 'The provider has no record. Escalate to get confirmation.');
  else if (e.providers.some((p) => p.status !== 'FAILED')) {
    const other = e.providers.find((p) => p.status !== 'FAILED')!;
    add('provider', 'Provider confirms failure', 'FAIL', `The provider reports ${other.status.toLowerCase()}.`);
  } else add('provider', 'Provider confirms failure', 'PASS', `Provider reference ${provider.providerRef} reports failed.`);

  add('debit', 'Customer debit confirmed', t.debitStatus === 'DEBITED' ? 'PASS' : 'FAIL',
    t.debitStatus === 'DEBITED' ? `Account ${t.accountRef} was debited ${naira(t.amountKobo)}.`
      : t.debitStatus === 'NOT_DEBITED' ? 'The customer was not debited.' : 'Debit status unknown. Check the ledger by requery.');

  const recorded = t.valueRecordedBy ? ` Recorded by ${findUser(t.valueRecordedBy)?.name ?? t.valueRecordedBy}: "${t.valueNote}"` : '';
  if (t.valueStatus === 'RECEIVED') add('value', `${valueLabel}: yes`, 'FAIL', `Value was delivered. A refund would pay twice.${recorded}`);
  else if (t.valueStatus === 'UNKNOWN') add('value', `${valueLabel}: unconfirmed`, 'WARN', 'Not confirmed either way. Gather evidence.');
  else if (t.valueStatus === 'PARTIAL') add('value', `${valueLabel}: partly`, 'PASS', `${naira(t.deliveredKobo ?? 0)} delivered; refund the rest.${recorded}`);
  else add('value', `${valueLabel}: no`, 'PASS', `Confirmed not delivered.${recorded}`);

  const done = t.reversalStatus === 'COMPLETED' || e.reversals.some((r) => r.state === 'COMPLETED');
  add('existing', 'Not already reversed', done ? 'FAIL' : 'PASS', done ? 'A reversal has already been posted.' : 'No completed reversal found.');

  const live = e.reversals.filter((r) => (r.state === 'AWAITING_APPROVAL' || r.state === 'INFO_REQUESTED') && r.id !== e.deciding);
  add('duplicate', 'No duplicate reversal request', live.length ? 'FAIL' : 'PASS', live.length ? 'Another request is already open.' : 'No other open request.');

  const settled = e.providers.reduce((n, p) => n + (p.settledKobo ?? 0), 0);
  add('settlement', 'No settlement against this payment', settled > (t.deliveredKobo ?? 0) ? 'FAIL' : 'PASS',
    settled > (t.deliveredKobo ?? 0) ? `Settlement report shows ${naira(settled)} moved.` : 'Nothing settled beyond what was delivered.');

  const amounts = e.providers.every((p) => p.amountKobo === t.amountKobo);
  const refund = refundAmount(t);
  add('amount', 'Refund amount agrees', refund <= 0 ? 'FAIL' : amounts ? 'PASS' : 'WARN',
    refund <= 0 ? 'Nothing left to refund.' : amounts ? `Refund ${naira(refund)} of ${naira(t.amountKobo)}.` : 'The provider records a different amount.');

  const twin = e.lookalikes?.[0];
  add('lookalike', 'No look-alike transaction', twin ? 'WARN' : 'PASS',
    twin ? `${twin.reference} has the same account, amount and channel within minutes.` : 'No retry of this payment found.');

  const failed = checks.filter((c) => c.result === 'FAIL');
  const warned = checks.filter((c) => c.result === 'WARN');
  const outcome = failed.length ? 'BLOCKED' : warned.length ? 'CONDITIONAL' : 'ELIGIBLE';
  const recommendation = outcome === 'ELIGIBLE' ? 'All verification checks passed. Eligible for reversal approval.'
    : outcome === 'CONDITIONAL' ? `Do not approve yet. ${warned.map((c) => c.detail).join(' ')}`
    : `Reversal is blocked. ${failed[0]!.detail}`;
  return { outcome, amountKobo: Math.max(refund, 0), recommendation, checks, at: new Date(now).toISOString() };
}

export type ReversalNeed = 'NOT_APPLICABLE' | 'NOT_REQUIRED' | 'UNDETERMINED' | 'REQUIRED' | 'UNVERIFIED' | 'ON_HOLD' | 'IN_PROGRESS' | 'COMPLETED';
export type NextAction = 'NONE' | 'REQUERY' | 'REQUEST_REVERSAL' | 'GATHER_EVIDENCE' | 'AWAIT_APPROVAL' | 'ANSWER_QUESTION' | 'REVIEW_EXCEPTION';
export interface Assessment { need: ReversalNeed; action: NextAction }

/** What the transaction table shows: is money owed, and what should happen next. */
export function assess(t: Transaction, e: Evidence, now: number): Assessment {
  const result = (need: ReversalNeed, action: NextAction): Assessment => ({ need, action });
  const difference = classifyMismatch(t, e.providers, now);
  const disagrees = difference !== null && !e.closed?.includes(difference);
  if (t.reversalStatus === 'COMPLETED') return result('COMPLETED', 'NONE');
  if (t.reversalStatus === 'AWAITING_APPROVAL') {
    return result('IN_PROGRESS', e.reversals.some((r) => r.state === 'INFO_REQUESTED') ? 'ANSWER_QUESTION' : 'AWAIT_APPROVAL');
  }
  if (t.status === 'PENDING') {
    return result('UNDETERMINED', e.providers.some((p) => p.status === 'NOT_FOUND') ? 'REVIEW_EXCEPTION' : 'REQUERY');
  }
  if (t.status === 'SUCCESSFUL') return result('NOT_APPLICABLE', disagrees ? 'REVIEW_EXCEPTION' : 'NONE');
  if (t.debitStatus === 'NOT_DEBITED') {
    return result('NOT_REQUIRED', e.providers.some((p) => p.status === 'SUCCESSFUL') ? 'REVIEW_EXCEPTION' : 'NONE');
  }
  if (t.debitStatus === 'UNKNOWN') return result('UNDETERMINED', 'REQUERY');
  const report = verifyReversal(t, e, now);
  if (report.outcome === 'ELIGIBLE') return result('REQUIRED', 'REQUEST_REVERSAL');
  if (report.outcome === 'CONDITIONAL') return result('UNVERIFIED', 'GATHER_EVIDENCE');
  const pending = e.providers.some((p) => p.status === 'PENDING');
  return result('ON_HOLD', pending ? 'REQUERY' : 'REVIEW_EXCEPTION');
}

/** Compare our record with the provider's. Returns null when they agree or it is too early to tell. */
export function classifyMismatch(
  internal: Transaction | undefined,
  external: ProviderRecord[],
  now: number,
): ExceptionType | null {
  const seenAt = internal?.createdAt ?? external[0]?.receivedAt;
  if (!seenAt || now - Date.parse(seenAt) < THRESHOLDS.reconGraceMin * MINUTE) return null;
  const found = external.filter((p) => p.status !== 'NOT_FOUND');
  if (!internal) return found.length ? 'MISSING_INTERNALLY' : null;
  if (!found.length) {
    // A transaction we rejected before it left the bank has no provider record by design.
    return internal.status === 'FAILED' && internal.debitStatus === 'NOT_DEBITED' ? null : 'MISSING_AT_PROVIDER';
  }
  if (found.length > 1) return 'DUPLICATE_RECORD';
  const p = found[0]!;
  if (p.amountKobo !== internal.amountKobo) return 'AMOUNT_MISMATCH';
  if (p.status !== internal.status) return 'STATUS_MISMATCH';
  if (p.settledKobo !== null) {
    const expected = internal.status === 'SUCCESSFUL' ? internal.amountKobo : (internal.deliveredKobo ?? 0);
    if (p.settledKobo !== expected) return 'SETTLEMENT_MISMATCH';
  }
  return null;
}

export type StageState = 'done' | 'failed' | 'unknown' | 'waiting';

/** The channel's lifecycle with how far this payment is known to have got. */
export function lifecycle(t: Transaction, settled: boolean): { label: string; state: StageState }[] {
  const stages = CHANNELS[t.type].stages;
  const card = stages[0] === 'Authorised';
  return stages.map((label, i) => {
    const last = i === stages.length - 1;
    if (last) return { label, state: settled ? 'done' : t.status === 'FAILED' ? 'failed' : 'waiting' };
    if (t.status === 'SUCCESSFUL') return { label, state: 'done' };
    const debitStage = label.includes('debited') || (card && i === 0);
    if (debitStage) return { label, state: t.debitStatus === 'DEBITED' ? 'done' : t.debitStatus === 'NOT_DEBITED' ? 'failed' : 'unknown' };
    if (/credited|dispensed|delivered/i.test(label) || (card && i === 2)) {
      const state: StageState = t.valueStatus === 'RECEIVED' ? 'done' : t.valueStatus === 'NOT_RECEIVED' ? 'failed' : 'unknown';
      return { label, state };
    }
    if (card && i === 1) return { label, state: t.valueStatus === 'RECEIVED' ? 'done' : t.status === 'FAILED' ? 'failed' : 'unknown' };
    // Intermediate steps such as "Sent to switch" follow from the debit.
    return { label, state: t.debitStatus === 'DEBITED' ? 'done' : t.debitStatus === 'NOT_DEBITED' ? 'waiting' : 'unknown' };
  });
}
