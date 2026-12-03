// Deterministic synthetic data. Nothing here describes a real bank, customer or provider.
import { CHANNELS, SERVICES } from './catalog.ts';
import { MINUTE, verifyReversal } from './rules.ts';
import { channelDetails, defaultSettings, generate, seededRandom } from './simulator.ts';
import { emptyData, type Data } from './store.ts';
import type {
  DebitStatus, ExceptionType, ProviderOutcome, ProviderRecord, ReversalStatus, TxnStatus, TxnType, ValueStatus,
} from './types.ts';

interface Spec {
  n: number;
  minutesAgo: number;
  type: TxnType;
  naira: number;
  status: TxnStatus;
  debit?: DebitStatus;
  value?: ValueStatus;
  deliveredNaira?: number;
  reversal?: ReversalStatus;
  code?: string;
  reason?: string;
  /** Provider report lines. Default: one line agreeing with our record. [] means none. */
  provider?: { status?: ProviderRecord['status']; naira?: number; settledNaira?: number }[];
  /** How a requery will be answered, when it differs from the record. */
  requery?: { outcome: ProviderOutcome; value?: ValueStatus; debit?: DebitStatus };
}

export function buildSeed(now: number): Data {
  const d = emptyData();
  const rand = seededRandom(42);
  const iso = (minutesAgo: number) => new Date(now - minutesAgo * MINUTE).toISOString();

  function add(x: Spec) {
    const id = `txn-${x.n}`;
    const reference = `TXN-${x.n}`;
    const channel = CHANNELS[x.type];
    const at = iso(x.minutesAgo);
    const done = iso(x.minutesAgo - 0.05);
    const amountKobo = x.naira * 100;
    const timeout = x.code === '68';
    const debit = x.debit ?? 'DEBITED';
    const value = x.value ?? (x.status === 'SUCCESSFUL' ? 'RECEIVED' : x.status === 'FAILED' ? 'NOT_RECEIVED' : 'UNKNOWN');
    d.transactions.push({
      id, reference, accountRef: `ACC-****${1000 + ((x.n * 7919) % 9000)}`, amountKobo, type: x.type, status: x.status,
      debitStatus: debit, valueStatus: value, deliveredKobo: x.deliveredNaira === undefined ? null : x.deliveredNaira * 100,
      valueRecordedBy: null, valueNote: null, reversalStatus: x.reversal ?? (x.status === 'FAILED' && debit === 'DEBITED' ? 'REQUIRED' : 'NOT_REQUIRED'),
      provider: channel.provider, failureCode: x.code ?? null, failureReason: x.reason ?? null, details: channelDetails(x.type, rand),
      createdAt: at, updatedAt: done,
    });
    d.txnEvents.push({ id: `ev-${x.n}-1`, transactionId: id, at, kind: 'STATUS', fromStatus: null, toStatus: 'PENDING', message: `${channel.label} received`, actor: 'system' });
    if (debit === 'DEBITED') d.txnEvents.push({ id: `ev-${x.n}-2`, transactionId: id, at: iso(x.minutesAgo - 0.01), kind: 'NOTE', fromStatus: null, toStatus: null, message: 'Customer account debited', actor: 'system' });
    d.txnEvents.push({
      id: `ev-${x.n}-3`, transactionId: id, at: done, kind: x.status === 'SUCCESSFUL' ? 'STATUS' : 'ERROR',
      fromStatus: x.status === 'PENDING' ? null : 'PENDING', toStatus: x.status === 'PENDING' ? null : x.status,
      message: x.reason ?? 'Provider approved the transaction', actor: 'system',
    });
    d.apiCalls.push({
      id: `api-${x.n}`, transactionId: id, service: channel.provider, method: 'POST', endpoint: '/v1/payments',
      httpStatus: timeout ? 504 : x.code === '96' ? 502 : 200, responseCode: x.code ?? '00',
      latencyMs: timeout ? 30_000 : 180 + Math.floor(rand() * 600), at: done,
      responseBody: timeout ? { status: 'TIMEOUT' } : { status: x.status, code: x.code ?? '00', message: x.reason ?? 'Approved' },
      error: timeout ? 'Gateway timeout' : x.code === '96' ? 'Bad gateway' : null,
    });
    const lines = x.provider ?? (x.status === 'FAILED' && debit === 'NOT_DEBITED' ? [] : [{}]);
    lines.forEach((p, i) => d.providerRecords.push({
      id: `prv-${x.n}-${i}`, reference, provider: channel.provider, providerRef: `PRV-${x.n * 31 + i}`,
      status: p.status ?? x.status, amountKobo: (p.naira ?? x.naira) * 100,
      settledKobo: p.settledNaira === undefined ? null : p.settledNaira * 100, receivedAt: done,
    }));
    d.simScripts.push({
      id: reference, outcome: x.requery?.outcome ?? (lines[0] ? (lines[0].status ?? x.status) : 'NOT_FOUND'),
      valueStatus: x.requery?.value ?? value, debitStatus: x.requery?.debit ?? debit, autoAfter: null,
    });
  }

  const timeout = { code: '68', reason: 'Timed out waiting for a response' };

  // ---- Scripted cases used in the walkthrough and the tests ----
  // Requery scenarios A to F.
  add({ n: 1001, minutesAgo: 25, type: 'NIP_TRANSFER', naira: 45_000, status: 'PENDING', ...timeout, provider: [{ status: 'PENDING' }], requery: { outcome: 'FAILED', value: 'NOT_RECEIVED' } }); // B
  add({ n: 1008, minutesAgo: 18, type: 'USSD_TRANSFER', naira: 7_500, status: 'PENDING', ...timeout, provider: [{ status: 'PENDING' }], requery: { outcome: 'SUCCESSFUL', value: 'RECEIVED' } }); // A
  add({ n: 1009, minutesAgo: 16, type: 'BILL_PAYMENT', naira: 12_000, status: 'PENDING', ...timeout, provider: [{ status: 'PENDING' }], requery: { outcome: 'PENDING' } }); // C
  add({ n: 1010, minutesAgo: 8, type: 'NIP_TRANSFER', naira: 30_000, status: 'FAILED', code: '91', reason: 'Beneficiary bank unavailable', requery: { outcome: 'FAILED' } }); // D
  add({ n: 1011, minutesAgo: 14, type: 'POS_PURCHASE', naira: 12_500, status: 'PENDING', code: '09', reason: 'Awaiting acquirer confirmation', provider: [{ status: 'PENDING' }], requery: { outcome: 'SUCCESSFUL', value: 'RECEIVED' } }); // E
  add({ n: 1012, minutesAgo: 13, type: 'CARD_ONLINE', naira: 100_000, status: 'PENDING', debit: 'UNKNOWN', code: '09', reason: 'Awaiting card processor confirmation', provider: [{ status: 'PENDING' }], requery: { outcome: 'NOT_FOUND', debit: 'DEBITED' } }); // F
  // Reconciliation cases.
  add({ n: 1002, minutesAgo: 80, type: 'NIP_TRANSFER', naira: 120_000, status: 'SUCCESSFUL', provider: [{ status: 'FAILED' }], requery: { outcome: 'FAILED', value: 'UNKNOWN' } });
  add({ n: 1003, minutesAgo: 80, type: 'BILL_PAYMENT', naira: 18_500, status: 'FAILED', code: '96', reason: 'Aggregator system error', provider: [{ status: 'SUCCESSFUL' }] });
  add({ n: 1004, minutesAgo: 140, type: 'POS_PURCHASE', naira: 32_000, status: 'SUCCESSFUL', provider: [{ naira: 23_000 }] });
  add({ n: 1006, minutesAgo: 200, type: 'ATM_NOT_ON_US', naira: 20_000, status: 'SUCCESSFUL', provider: [] });
  add({ n: 1017, minutesAgo: 65, type: 'POS_PURCHASE', naira: 9_800, status: 'SUCCESSFUL', provider: [{}, {}] });
  add({ n: 1018, minutesAgo: 190, type: 'CARD_ONLINE', naira: 15_000, status: 'SUCCESSFUL', provider: [{ settledNaira: 14_250 }] });
  d.providerRecords.push({ id: 'prv-1007', reference: 'TXN-1007', provider: 'switch-gateway', providerRef: 'PRV-31217', status: 'SUCCESSFUL', amountKobo: 7_500_000, settledKobo: null, receivedAt: iso(170) });
  // Reversal cases.
  add({ n: 1005, minutesAgo: 95, type: 'NIP_TRANSFER', naira: 250_000, status: 'FAILED', reversal: 'AWAITING_APPROVAL', code: '91', reason: 'Beneficiary bank unavailable' });
  add({ n: 1013, minutesAgo: 45, type: 'ATM_ON_US', naira: 20_000, status: 'FAILED', code: 'DNS', reason: 'Account debited, no cash dispensed' });
  add({ n: 1014, minutesAgo: 120, type: 'ATM_NOT_ON_US', naira: 20_000, status: 'FAILED', value: 'PARTIAL', deliveredNaira: 8_000, code: 'PART', reason: 'Partial cash dispense' });
  add({ n: 1015, minutesAgo: 35, type: 'NIP_TRANSFER', naira: 85_000, status: 'FAILED', value: 'UNKNOWN', reversal: 'AWAITING_APPROVAL', code: '96', reason: 'Switch system error' });
  add({ n: 1016, minutesAgo: 22, type: 'USSD_TRANSFER', naira: 50_000, status: 'FAILED', debit: 'NOT_DEBITED', code: '51', reason: 'Insufficient funds' });

  // ---- Background traffic across the last 24 hours ----
  const settings = { ...defaultSettings(now), minNaira: 500, maxNaira: 200_000, autoReversalPct: 0 };
  for (let i = 0; i < 240; i++) {
    const minutesAgo = 12 + Math.floor((i / 240) * 1400);
    const g = generate({ settings, random: rand, key: String(2000 + i), reference: `TXN-${2000 + i}`, at: now - minutesAgo * MINUTE, settled: minutesAgo > 360 });
    const t = g.transaction;
    // History is settled: anything that was pending has since completed.
    if (t.status === 'PENDING') {
      Object.assign(t, { status: 'SUCCESSFUL', debitStatus: 'DEBITED', valueStatus: 'RECEIVED', reversalStatus: 'NOT_REQUIRED', failureCode: null, failureReason: null });
      g.providerRecords.forEach((p) => Object.assign(p, { status: 'SUCCESSFUL', settledKobo: minutesAgo > 360 ? t.amountKobo : null }));
      g.events[g.events.length - 1] = { ...g.events.at(-1)!, kind: 'STATUS', fromStatus: 'PENDING', toStatus: 'SUCCESSFUL', message: 'Provider approved the transaction' };
      Object.assign(g.apiCall, { httpStatus: 200, responseCode: '00', error: null, latencyMs: 400, responseBody: { status: 'SUCCESSFUL', code: '00', message: 'Approved' } });
      Object.assign(g.script, { outcome: 'SUCCESSFUL', valueStatus: 'RECEIVED', debitStatus: 'DEBITED' });
    }
    g.script.autoAfter = null;
    if (t.status === 'FAILED' && t.debitStatus === 'DEBITED') {
      // Earlier failures were checked and refunded; most inside their deadline, a few late.
      if (t.valueStatus === 'UNKNOWN') Object.assign(t, { valueStatus: 'NOT_RECEIVED' });
      g.providerRecords.forEach((p) => { p.status = 'FAILED'; });
      g.script.valueStatus = t.valueStatus;
      const instant = t.type === 'NIP_TRANSFER' || t.type === 'USSD_TRANSFER';
      const took = instant ? (rand() < 0.8 ? 4 : 22) : 5;
      const requested = iso(minutesAgo - 1);
      const decided = iso(Math.max(minutesAgo - took, 0));
      const report = verifyReversal(t, { providers: g.providerRecords, reversals: [] }, now - minutesAgo * MINUTE);
      t.reversalStatus = 'COMPLETED';
      d.reversals.push({ id: `rev-${2000 + i}`, transactionId: t.id, state: 'COMPLETED', amountKobo: report.amountKobo, reason: 'Automatic reversal after confirmed failure', requestedBy: 'system', requestedAt: requested, decidedBy: 'system', decidedAt: decided, verification: report, infoRequest: null, infoResponse: null, overrideReason: null });
      g.events.push({ id: `ev-${2000 + i}-4`, transactionId: t.id, at: decided, kind: 'REVERSAL', fromStatus: null, toStatus: null, message: 'Automatic reversal posted', actor: 'system' });
    }
    d.transactions.push(t);
    d.txnEvents.push(...g.events);
    d.apiCalls.push(g.apiCall);
    d.providerRecords.push(...g.providerRecords);
    d.simScripts.push(g.script);
  }

  // Requests already waiting for a supervisor.
  const request = (n: number, minutesAgo: number, reason: string) => {
    const t = d.transactions.find((x) => x.reference === `TXN-${n}`)!;
    const report = verifyReversal(t, { providers: d.providerRecords.filter((p) => p.reference === t.reference), reversals: [] }, now - minutesAgo * MINUTE);
    d.reversals.push({ id: `rev-${n}`, transactionId: t.id, state: 'AWAITING_APPROVAL', amountKobo: report.amountKobo, reason, requestedBy: 'ada', requestedAt: iso(minutesAgo), decidedBy: null, decidedAt: null, verification: report, infoRequest: null, infoResponse: null, overrideReason: null });
    d.txnEvents.push({ id: `ev-${n}-4`, transactionId: t.id, at: iso(minutesAgo), kind: 'REVERSAL', fromStatus: null, toStatus: null, message: `Reversal requested: ${reason}`, actor: 'ada' });
    d.auditLog.push({ id: `aud-seed-${n}`, at: iso(minutesAgo), actorId: 'ada', actorRole: 'OPS_ANALYST', action: 'REVERSAL_REQUESTED', entityType: 'transaction', entityId: t.reference, before: { reversalStatus: 'REQUIRED' }, after: { reversalStatus: 'AWAITING_APPROVAL', verification: report.outcome }, reason });
  };
  request(1005, 70, 'Beneficiary bank unavailable; provider confirms failure');
  request(1015, 20, 'Customer complaint: money left the account');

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
  exception(1002, 'STATUS_MISMATCH', 75);
  exception(1003, 'STATUS_MISMATCH', 74);
  exception(1004, 'AMOUNT_MISMATCH', 130);
  exception(1006, 'MISSING_AT_PROVIDER', 190);
  exception(1007, 'MISSING_INTERNALLY', 160);
  exception(1017, 'DUPLICATE_RECORD', 55);
  exception(1018, 'SETTLEMENT_MISMATCH', 100);
  const waiting = d.reconExceptions.find((e) => e.id === 'exc-1004')!;
  Object.assign(waiting, { state: 'AWAITING_APPROVAL', proposedResolution: 'ESCALATE_TO_PROVIDER', proposalNote: 'Provider amount is lower than our debit', proposedBy: 'ada' });
  d.auditLog.push({ id: 'aud-seed-exc', at: iso(100), actorId: 'ada', actorRole: 'OPS_ANALYST', action: 'RESOLUTION_PROPOSED', entityType: 'exception', entityId: 'TXN-1004', before: { state: 'OPEN' }, after: { state: 'AWAITING_APPROVAL', resolution: 'ESCALATE_TO_PROVIDER' }, reason: 'Provider amount is lower than our debit' });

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
  d.simSettings.push(defaultSettings(now));
  return d;
}
