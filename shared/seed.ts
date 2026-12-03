// Deterministic synthetic data. Nothing here describes a real bank, customer or provider.
import { MINUTE } from './rules.ts';
import { emptyData, type Data } from './store.ts';
import type { ExceptionType, ReversalStatus, TxnStatus, TxnType } from './types.ts';

const SERVICE: Record<TxnType, string> = {
  NIP_TRANSFER: 'switch-gateway', ATM_ON_US: 'core-ledger', ATM_NOT_ON_US: 'card-processor',
  CARD_PURCHASE: 'card-processor', BILL_PAYMENT: 'bill-aggregator', AIRTIME: 'bill-aggregator',
};
export const SERVICES = ['core-ledger', 'switch-gateway', 'card-processor', 'bill-aggregator', 'notification-service'];

const FAILURES = [
  { code: 'F51', reason: 'Insufficient funds', debited: false },
  { code: 'F91', reason: 'Beneficiary institution unavailable', debited: true },
  { code: 'F96', reason: 'Processor system error', debited: true },
];

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Spec {
  n: number;
  minutesAgo: number;
  type: TxnType;
  naira: number;
  status: TxnStatus;
  debited: boolean;
  reversal?: ReversalStatus;
  code?: string;
  reason?: string;
  provider?: { status: TxnStatus; naira?: number } | null;
}

export function buildSeed(now: number): Data {
  const d = emptyData();
  const rand = random(42);
  const iso = (minutesAgo: number) => new Date(now - minutesAgo * MINUTE).toISOString();

  function add(x: Spec) {
    const id = `txn-${x.n}`;
    const reference = `TXN-${x.n}`;
    const service = SERVICE[x.type];
    const at = iso(x.minutesAgo);
    const done = iso(x.minutesAgo - 0.05);
    const amountKobo = x.naira * 100;
    const timeout = x.status === 'PENDING';
    d.transactions.push({
      id, reference, accountRef: `ACC-****${1000 + ((x.n * 7919) % 9000)}`, amountKobo, type: x.type, status: x.status,
      customerDebited: x.debited, reversalStatus: x.reversal ?? 'NOT_REQUIRED', provider: service,
      failureCode: x.code ?? null, failureReason: x.reason ?? null, createdAt: at, updatedAt: done,
    });
    d.txnEvents.push({ id: `ev-${x.n}-1`, transactionId: id, at, kind: 'STATUS', fromStatus: null, toStatus: 'PENDING', message: 'Transaction received', actor: 'system' });
    if (x.debited) {
      d.txnEvents.push({ id: `ev-${x.n}-2`, transactionId: id, at: iso(x.minutesAgo - 0.01), kind: 'NOTE', fromStatus: null, toStatus: null, message: 'Customer account debited', actor: 'system' });
    }
    d.txnEvents.push({
      id: `ev-${x.n}-3`, transactionId: id, at: done, kind: x.status === 'SUCCESSFUL' ? 'STATUS' : 'ERROR',
      fromStatus: timeout ? null : 'PENDING', toStatus: timeout ? null : x.status,
      message: x.reason ?? 'Provider approved the transaction', actor: 'system',
    });
    d.apiCalls.push({
      id: `api-${x.n}`, transactionId: id, service, method: 'POST', endpoint: '/v1/payments',
      httpStatus: timeout ? 504 : x.code === 'F96' ? 502 : 200, responseCode: x.code ?? '00',
      latencyMs: timeout ? 30000 : 180 + Math.floor(rand() * 600), at: done,
      responseBody: timeout ? { status: 'TIMEOUT' } : { status: x.status, code: x.code ?? '00', message: x.reason ?? 'Approved' },
      error: timeout ? 'Gateway timeout' : x.code === 'F96' ? 'Bad gateway' : null,
    });
    const p = x.provider === undefined ? { status: x.status } : x.provider;
    if (p && !(x.status === 'FAILED' && !x.debited)) {
      d.providerRecords.push({
        id: `prv-${x.n}`, reference, provider: service, providerRef: `PRV-${x.n * 31}`,
        status: p.status, amountKobo: (p.naira ?? x.naira) * 100, receivedAt: done,
      });
    }
  }

  // Scripted cases used in the demo script and the tests.
  add({ n: 1001, minutesAgo: 25, type: 'NIP_TRANSFER', naira: 45_000, status: 'PENDING', debited: true, code: 'T01', reason: 'Timed out waiting for switch response', provider: { status: 'FAILED' } });
  add({ n: 1002, minutesAgo: 55, type: 'NIP_TRANSFER', naira: 120_000, status: 'SUCCESSFUL', debited: true, provider: { status: 'FAILED' } });
  add({ n: 1003, minutesAgo: 80, type: 'BILL_PAYMENT', naira: 18_500, status: 'FAILED', debited: true, reversal: 'REQUIRED', code: 'F96', reason: 'Processor system error', provider: { status: 'SUCCESSFUL' } });
  add({ n: 1004, minutesAgo: 140, type: 'CARD_PURCHASE', naira: 32_000, status: 'SUCCESSFUL', debited: true, provider: { status: 'SUCCESSFUL', naira: 23_000 } });
  add({ n: 1005, minutesAgo: 95, type: 'NIP_TRANSFER', naira: 250_000, status: 'FAILED', debited: true, reversal: 'AWAITING_APPROVAL', code: 'F91', reason: 'Beneficiary institution unavailable' });
  add({ n: 1006, minutesAgo: 200, type: 'ATM_NOT_ON_US', naira: 20_000, status: 'SUCCESSFUL', debited: true, provider: null });
  add({ n: 1008, minutesAgo: 18, type: 'AIRTIME', naira: 2_000, status: 'PENDING', debited: true, code: 'T01', reason: 'Timed out waiting for aggregator response', provider: { status: 'SUCCESSFUL' } });
  d.providerRecords.push({ id: 'prv-1007', reference: 'TXN-1007', provider: 'switch-gateway', providerRef: 'PRV-31217', status: 'SUCCESSFUL', amountKobo: 7_500_000, receivedAt: iso(170) });

  // Background traffic across the last 24 hours.
  const types = Object.keys(SERVICE) as TxnType[];
  for (let i = 0; i < 240; i++) {
    const n = 2000 + i;
    const minutesAgo = 6 + Math.floor((i / 240) * 1400);
    const type = types[Math.floor(rand() * types.length)]!;
    const naira = (1 + Math.floor(rand() * 400)) * 500;
    const failed = rand() < 0.07;
    const f = FAILURES[Math.floor(rand() * FAILURES.length)]!;
    add({
      n, minutesAgo, type, naira, status: failed ? 'FAILED' : 'SUCCESSFUL', debited: failed ? f.debited : true,
      reversal: failed && f.debited ? 'COMPLETED' : 'NOT_REQUIRED', code: failed ? f.code : undefined, reason: failed ? f.reason : undefined,
    });
    if (failed && f.debited) {
      // Earlier failures were refunded; most inside their deadline, a few late.
      const took = type === 'NIP_TRANSFER' ? (rand() < 0.8 ? 4 : 22) : 5;
      const requested = iso(minutesAgo - 1);
      const decided = iso(Math.max(minutesAgo - took, 0));
      d.reversals.push({ id: `rev-${n}`, transactionId: `txn-${n}`, state: 'COMPLETED', reason: 'Automatic reversal after confirmed failure', requestedBy: 'system', requestedAt: requested, decidedBy: 'system', decidedAt: decided });
      d.txnEvents.push({ id: `ev-${n}-4`, transactionId: `txn-${n}`, at: decided, kind: 'REVERSAL', fromStatus: null, toStatus: null, message: 'Automatic reversal posted', actor: 'system' });
    }
  }

  d.reversals.push({ id: 'rev-1005', transactionId: 'txn-1005', state: 'AWAITING_APPROVAL', reason: 'Beneficiary bank unavailable; provider confirms failure', requestedBy: 'ada', requestedAt: iso(70), decidedBy: null, decidedAt: null });
  d.txnEvents.push({ id: 'ev-1005-4', transactionId: 'txn-1005', at: iso(70), kind: 'REVERSAL', fromStatus: null, toStatus: null, message: 'Reversal requested: provider confirms failure', actor: 'ada' });
  d.auditLog.push({ id: 'aud-seed-1', at: iso(70), actorId: 'ada', actorRole: 'OPS_ANALYST', action: 'REVERSAL_REQUESTED', entityType: 'transaction', entityId: 'TXN-1005', before: { reversalStatus: 'REQUIRED' }, after: { reversalStatus: 'AWAITING_APPROVAL' }, reason: 'Beneficiary bank unavailable; provider confirms failure' });

  const exception = (n: number, type: ExceptionType, age: number) => {
    const t = d.transactions.find((x) => x.reference === `TXN-${n}`);
    const p = d.providerRecords.find((x) => x.reference === `TXN-${n}`);
    d.reconExceptions.push({
      id: `exc-${n}`, reference: `TXN-${n}`, type, state: 'OPEN',
      internalStatus: t?.status ?? null, providerStatus: p?.status ?? null,
      internalAmountKobo: t?.amountKobo ?? null, providerAmountKobo: p?.amountKobo ?? null,
      proposedResolution: null, proposalNote: null, proposedBy: null, decidedBy: null, createdAt: iso(age), resolvedAt: null,
    });
  };
  exception(1001, 'STATUS_MISMATCH', 19);
  exception(1002, 'STATUS_MISMATCH', 48);
  exception(1003, 'STATUS_MISMATCH', 74);
  exception(1004, 'AMOUNT_MISMATCH', 130);
  exception(1006, 'MISSING_AT_PROVIDER', 190);
  exception(1007, 'MISSING_INTERNALLY', 160);
  exception(1008, 'STATUS_MISMATCH', 12);
  const waiting = d.reconExceptions.find((e) => e.id === 'exc-1004')!;
  Object.assign(waiting, { state: 'AWAITING_APPROVAL', proposedResolution: 'ESCALATE_TO_PROVIDER', proposalNote: 'Provider amount is lower than our debit', proposedBy: 'ada' });
  d.auditLog.push({ id: 'aud-seed-2', at: iso(100), actorId: 'ada', actorRole: 'OPS_ANALYST', action: 'RESOLUTION_PROPOSED', entityType: 'exception', entityId: 'TXN-1004', before: { state: 'OPEN' }, after: { state: 'AWAITING_APPROVAL', resolution: 'ESCALATE_TO_PROVIDER' }, reason: 'Provider amount is lower than our debit' });

  // Health: one sample per service every 5 minutes for 24 hours.
  for (const service of SERVICES) {
    for (let m = 24 * 60 - 5; m >= 0; m -= 5) {
      const outage = service === 'switch-gateway' && m >= 230 && m <= 245;
      const slow = service === 'bill-aggregator' && m <= 25;
      const requests = 90 + Math.floor(rand() * 120);
      d.healthSamples.push({
        id: `hs-${service}-${m}`, service, at: iso(m), requests,
        errors: outage ? Math.floor(requests * 0.8) : slow ? Math.floor(requests * 0.09) : Math.floor(rand() * 3),
        p95Ms: outage ? 9000 : slow ? 3100 + Math.floor(rand() * 400) : 220 + Math.floor(rand() * 380), up: !outage,
      });
    }
  }
  return d;
}
