// Business rules as pure functions. Every rule here maps to a requirement in the PRD.
import type { ExceptionType, ProviderRecord, Role, Transaction, TxnType } from './types.ts';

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
};

/**
 * Minutes allowed to return money after a failed, debited transaction.
 * NIP: CBN instant payment regulation (2018). ATM: CBN ATM guidelines (March 2026);
 * on-us reversal should be instant, 24h is the ceiling for manual reversal.
 * The other values are internal targets assumed for this prototype.
 */
export const REVERSAL_SLA_MIN: Record<TxnType, number> = {
  NIP_TRANSFER: 10,
  ATM_ON_US: 24 * 60,
  ATM_NOT_ON_US: 48 * 60,
  CARD_PURCHASE: 24 * 60,
  BILL_PAYMENT: 24 * 60,
  AIRTIME: 24 * 60,
};

export const PERMISSIONS = {
  requery: ['OPS_ANALYST', 'OPS_SUPERVISOR'],
  requestReversal: ['OPS_ANALYST', 'OPS_SUPERVISOR'],
  decideReversal: ['OPS_SUPERVISOR'],
  proposeResolution: ['OPS_ANALYST', 'OPS_SUPERVISOR'],
  decideResolution: ['OPS_SUPERVISOR'],
  acknowledgeAlert: ['OPS_ANALYST', 'OPS_SUPERVISOR', 'ENGINEER'],
  viewAudit: ['OPS_SUPERVISOR', 'AUDITOR'],
  simulate: ['OPS_ANALYST', 'OPS_SUPERVISOR', 'ENGINEER'],
} satisfies Record<string, Role[]>;

export type Permission = keyof typeof PERMISSIONS;
export const can = (role: Role, p: Permission): boolean => (PERMISSIONS[p] as Role[]).includes(role);

export function reversalDueAt(t: Transaction): string {
  return new Date(Date.parse(t.updatedAt) + REVERSAL_SLA_MIN[t.type] * MINUTE).toISOString();
}

/** Why a reversal is not allowed, or null when it is. A timeout (PENDING) is never reversible. */
export function reversalBlocker(t: Transaction, provider: ProviderRecord | undefined): string | null {
  if (t.reversalStatus === 'COMPLETED') return 'This transaction has already been reversed.';
  if (t.reversalStatus === 'AWAITING_APPROVAL') return 'A reversal is already awaiting approval.';
  if (t.status === 'PENDING') return 'Status is unconfirmed. Requery the provider before reversing.';
  if (t.status === 'SUCCESSFUL') return 'Successful transactions cannot be reversed from this tool.';
  if (!t.customerDebited) return 'The customer was not debited, so there is nothing to reverse.';
  if (!provider) return 'The provider has no record of this transaction. Escalate it to get confirmation first.';
  if (provider.status === 'SUCCESSFUL') return 'The provider reports success. Resolve the reconciliation exception first.';
  if (provider.status === 'PENDING') return 'The provider still reports pending. Requery before reversing.';
  return null;
}

/** Compare our record with the provider's. Returns null when they agree or it is too early to tell. */
export function classifyMismatch(
  internal: Transaction | undefined,
  external: ProviderRecord | undefined,
  now: number,
): ExceptionType | null {
  const seenAt = internal?.createdAt ?? external?.receivedAt;
  if (!seenAt || now - Date.parse(seenAt) < THRESHOLDS.reconGraceMin * MINUTE) return null;
  if (internal && !external) {
    // A transaction we rejected before it left the bank has no provider record by design.
    return internal.status === 'FAILED' && !internal.customerDebited ? null : 'MISSING_AT_PROVIDER';
  }
  if (!internal) return external ? 'MISSING_INTERNALLY' : null;
  if (internal.amountKobo !== external!.amountKobo) return 'AMOUNT_MISMATCH';
  return internal.status !== external!.status ? 'STATUS_MISMATCH' : null;
}
