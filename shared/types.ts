export type Role = 'OPS_ANALYST' | 'OPS_SUPERVISOR' | 'ENGINEER' | 'AUDITOR';

export interface User { id: string; name: string; role: Role }

export type TxnType = 'NIP_TRANSFER' | 'ATM_ON_US' | 'ATM_NOT_ON_US' | 'CARD_PURCHASE' | 'BILL_PAYMENT' | 'AIRTIME';
export type TxnStatus = 'SUCCESSFUL' | 'PENDING' | 'FAILED';
export type ReversalStatus = 'NOT_REQUIRED' | 'REQUIRED' | 'AWAITING_APPROVAL' | 'COMPLETED';

export interface Transaction {
  id: string;
  reference: string;
  accountRef: string;
  amountKobo: number;
  type: TxnType;
  status: TxnStatus;
  customerDebited: boolean;
  reversalStatus: ReversalStatus;
  provider: string;
  failureCode: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export type EventKind = 'STATUS' | 'API' | 'ERROR' | 'REVERSAL' | 'NOTE';

export interface TxnEvent {
  id: string;
  transactionId: string;
  at: string;
  kind: EventKind;
  fromStatus: TxnStatus | null;
  toStatus: TxnStatus | null;
  message: string;
  actor: string;
}

export interface ApiCall {
  id: string;
  transactionId: string | null;
  service: string;
  method: string;
  endpoint: string;
  httpStatus: number | null;
  responseCode: string | null;
  latencyMs: number;
  at: string;
  responseBody: Record<string, unknown> | null;
  error: string | null;
}

export interface ProviderRecord {
  id: string;
  reference: string;
  provider: string;
  providerRef: string;
  status: TxnStatus;
  amountKobo: number;
  receivedAt: string;
}

export type ExceptionType = 'STATUS_MISMATCH' | 'AMOUNT_MISMATCH' | 'MISSING_AT_PROVIDER' | 'MISSING_INTERNALLY';
export type ExceptionState = 'OPEN' | 'AWAITING_APPROVAL' | 'ESCALATED' | 'RESOLVED';
export type Resolution = 'ACCEPT_PROVIDER_STATUS' | 'ESCALATE_TO_PROVIDER' | 'CLOSE_WITH_NOTE';

export interface ReconException {
  id: string;
  reference: string;
  type: ExceptionType;
  state: ExceptionState;
  internalStatus: TxnStatus | null;
  providerStatus: TxnStatus | null;
  internalAmountKobo: number | null;
  providerAmountKobo: number | null;
  proposedResolution: Resolution | null;
  proposalNote: string | null;
  proposedBy: string | null;
  decidedBy: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface Reversal {
  id: string;
  transactionId: string;
  state: 'AWAITING_APPROVAL' | 'COMPLETED' | 'REJECTED';
  reason: string;
  requestedBy: string;
  requestedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
}

export interface HealthSample {
  id: string;
  service: string;
  at: string;
  requests: number;
  errors: number;
  p95Ms: number;
  up: boolean;
}

export type AlertType = 'UNREVERSED_FAILURE' | 'FAILURE_SPIKE' | 'DELAYED_TRANSACTION' | 'RECON_MISMATCH' | 'API_FAILURE';
export type Severity = 'CRITICAL' | 'WARNING';

export interface Alert {
  id: string;
  type: AlertType;
  severity: Severity;
  dedupeKey: string;
  entityId: string;
  message: string;
  state: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
  createdAt: string;
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  notifiedAt: string | null;
}

export interface AuditEntry {
  id: string;
  at: string;
  actorId: string;
  actorRole: Role | 'SYSTEM';
  action: string;
  entityType: string;
  entityId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string | null;
}

export interface Tables {
  transactions: Transaction;
  txnEvents: TxnEvent;
  apiCalls: ApiCall;
  providerRecords: ProviderRecord;
  reconExceptions: ReconException;
  reversals: Reversal;
  healthSamples: HealthSample;
  alerts: Alert;
  auditLog: AuditEntry;
}
export type TableName = keyof Tables;
