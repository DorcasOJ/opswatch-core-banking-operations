export type Role =
  | "OPS_ANALYST"
  | "OPS_SUPERVISOR"
  | "OPS_MANAGER"
  | "ENGINEER"
  | "AUDITOR";

export interface User {
  id: string;
  name: string;
  role: Role;
}

export type TxnType =
  | "NIP_TRANSFER"
  | "POS_PURCHASE"
  | "ATM_ON_US"
  | "ATM_NOT_ON_US"
  | "CARD_ONLINE"
  | "USSD_TRANSFER"
  | "BILL_PAYMENT"
  | "AIRTIME";
export type TxnStatus = "SUCCESSFUL" | "PENDING" | "FAILED";
/** What a provider answers. NOT_FOUND means it has no record of the reference. */
export type ProviderStatus = TxnStatus | "NOT_FOUND";
export type DebitStatus = "DEBITED" | "NOT_DEBITED" | "UNKNOWN";
/** Did the other side get the value: beneficiary credit, cash dispensed, merchant credit, biller delivery. */
export type ValueStatus = "RECEIVED" | "NOT_RECEIVED" | "PARTIAL" | "UNKNOWN";
export type ReversalStatus =
  | "NOT_REQUIRED"
  | "REQUIRED"
  | "AWAITING_APPROVAL"
  | "COMPLETED";

export interface Transaction {
  id: string;
  reference: string;
  accountRef: string;
  amountKobo: number;
  type: TxnType;
  status: TxnStatus;
  debitStatus: DebitStatus;
  valueStatus: ValueStatus;
  /** Only for PARTIAL: how much was delivered, for example cash an ATM dispensed. */
  deliveredKobo: number | null;
  /** Set when a person, not a system, recorded the value status. */
  valueRecordedBy: string | null;
  valueNote: string | null;
  reversalStatus: ReversalStatus;
  provider: string;
  failureCode: string | null;
  failureReason: string | null;
  /** Channel-specific fields such as terminal ID, ATM ID or USSD session. */
  details: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export type EventKind = "STATUS" | "API" | "ERROR" | "REVERSAL" | "NOTE";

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
  status: ProviderStatus;
  amountKobo: number;
  /** Amount on the settlement report. Null until a settlement line arrives. */
  settledKobo: number | null;
  receivedAt: string;
}

export type ExceptionType =
  | "STATUS_MISMATCH"
  | "AMOUNT_MISMATCH"
  | "MISSING_AT_PROVIDER"
  | "MISSING_INTERNALLY"
  | "DUPLICATE_RECORD"
  | "SETTLEMENT_MISMATCH";
export type ExceptionState =
  | "OPEN"
  | "AWAITING_APPROVAL"
  | "ESCALATED"
  | "RESOLVED";
export type Resolution =
  | "ACCEPT_PROVIDER_STATUS"
  | "ESCALATE_TO_PROVIDER"
  | "CLOSE_WITH_NOTE";

export interface ReconException {
  id: string;
  reference: string;
  type: ExceptionType;
  state: ExceptionState;
  internalStatus: TxnStatus | null;
  providerStatus: ProviderStatus | null;
  internalAmountKobo: number | null;
  providerAmountKobo: number | null;
  proposedResolution: Resolution | null;
  proposalNote: string | null;
  proposedBy: string | null;
  decidedBy: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export type CheckResult = "PASS" | "WARN" | "FAIL";
export interface VerificationCheck {
  key: string;
  label: string;
  result: CheckResult;
  detail: string;
}
/** ELIGIBLE: all pass. CONDITIONAL: evidence missing. BLOCKED: reversing would be unsafe. */
export type VerificationOutcome = "ELIGIBLE" | "CONDITIONAL" | "BLOCKED";
export interface VerificationReport {
  outcome: VerificationOutcome;
  amountKobo: number;
  recommendation: string;
  checks: VerificationCheck[];
  at: string;
}

export type ReversalState =
  | "AWAITING_APPROVAL"
  | "INFO_REQUESTED"
  | "COMPLETED"
  | "REJECTED";
export interface Reversal {
  id: string;
  transactionId: string;
  state: ReversalState;
  amountKobo: number;
  reason: string;
  requestedBy: string;
  requestedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  /** Evidence as it stood at the last request or decision. */
  verification: VerificationReport | null;
  infoRequest: string | null;
  infoResponse: string | null;
  overrideReason: string | null;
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

export type AlertType =
  | "UNREVERSED_FAILURE"
  | "FAILURE_SPIKE"
  | "DELAYED_TRANSACTION"
  | "RECON_MISMATCH"
  | "API_FAILURE";
export type Severity = "CRITICAL" | "WARNING";
export type AlertState = "NEW" | "ACKNOWLEDGED" | "RESOLVED";

export interface Alert {
  id: string;
  type: AlertType;
  severity: Severity;
  dedupeKey: string;
  entityId: string;
  message: string;
  state: AlertState;
  createdAt: string;
  /** Escalation timers start here. */
  criticalSince: string | null;
  ownerId: string | null;
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
  ackComment: string | null;
  resolvedAt: string | null;
}

export type NotificationStage =
  | "RAISED"
  | "ACK_OVERDUE"
  | "RESOLVE_OVERDUE"
  | "RESOLVED";
export interface Notification {
  id: string;
  alertId: string;
  stage: NotificationStage;
  audience: string;
  message: string;
  createdAt: string;
  sentAt: string | null;
}

export interface AuditEntry {
  id: string;
  at: string;
  actorId: string;
  actorRole: Role | "SYSTEM";
  action: string;
  entityType: string;
  entityId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string | null;
}

/** Simulator only: how the pretend provider and ledger answer a requery for one reference (the id). */
export type ProviderOutcome = ProviderStatus | "TIMEOUT";
export interface SimScript {
  id: string;
  outcome: ProviderOutcome;
  valueStatus: ValueStatus;
  debitStatus: DebitStatus;
  /** When set, the simulated core system settles this transaction by itself after this time. */
  autoAfter: string | null;
}

export type ScenarioKey =
  | "NORMAL"
  | "PROVIDER_DEGRADATION"
  | "FAILURE_SPIKE"
  | "TIMEOUT_INCIDENT"
  | "RECON_DISCREPANCY"
  | "DUPLICATES"
  | "DELAYED_REVERSAL";

export interface SimSettings {
  id: string;
  enabled: boolean;
  scenario: ScenarioKey;
  incidentService: string;
  perMinute: number;
  minNaira: number;
  maxNaira: number;
  channels: TxnType[];
  successPct: number;
  failedPct: number;
  pendingPct: number;
  timeoutPct: number;
  autoReversalPct: number;
  lastTickAt: string;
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
  notifications: Notification;
  auditLog: AuditEntry;
  simScripts: SimScript;
  simSettings: SimSettings;
}
export type TableName = keyof Tables;
