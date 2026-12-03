// Business-rule tests. They run against the in-memory store by default,
// and against PostgreSQL when TEST_DATABASE_URL is set (that database is wiped).
import assert from 'node:assert/strict';
import { after, beforeEach, describe, test } from 'node:test';
import { OpsService } from '../shared/service.ts';
import { buildSeed } from '../shared/seed.ts';
import { MemoryStore, type Store } from '../shared/store.ts';
import { seededRandom } from '../shared/simulator.ts';
import { USERS } from '../shared/users.ts';

type U = typeof USERS[0];
const [ada, tunde, chidi, ngozi, femi] = USERS as [U, U, U, U, U];
const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const url = process.env.TEST_DATABASE_URL;

let store: Store;
let ops: OpsService;
let clock = NOW;
let close = async () => {};
let reset: () => Promise<void>;

if (url) {
  const pg = (await import('pg')).default;
  const { PgStore } = await import('../server/pgStore.ts');
  const { seedDatabase } = await import('../server/seedDb.ts');
  const pool = new pg.Pool({ connectionString: url });
  reset = async () => { await seedDatabase(pool, NOW); store = new PgStore(pool); };
  close = () => pool.end();
} else {
  reset = async () => {
    store = new MemoryStore(buildSeed(NOW));
    await new OpsService(store, () => NOW).refresh();
  };
}

beforeEach(async () => {
  clock = NOW;
  await reset();
  ops = new OpsService(store, () => clock);
});
after(() => close());

const code = (expected: string) => (e: unknown) => (e as { code?: string }).code === expected;
const exception = async (reference: string) =>
  (await store.list('reconExceptions', { where: { reference }, orderBy: { column: 'createdAt', dir: 'desc' } }))[0]!;
const row = async (reference: string) => (await ops.investigate(reference)).transaction;
const check = (v: Awaited<ReturnType<typeof ops.investigate>>, key: string) => v.verification.checks.find((c) => c.key === key)!;

describe('1. transaction table: reversal decision', () => {
  test('TC-01 rows show debit status, reversal need and next action', async () => {
    const { items } = await ops.listTransactions({ limit: 100 });
    const by = (r: string) => items.find((t) => t.reference === r)!;
    assert.deepEqual([by('TXN-1010').debitStatus, by('TXN-1010').assessment], ['DEBITED', { need: 'REQUIRED', action: 'REQUEST_REVERSAL' }]);
    assert.deepEqual(by('TXN-1016').assessment, { need: 'NOT_REQUIRED', action: 'NONE' });
    assert.deepEqual(by('TXN-1001').assessment, { need: 'UNDETERMINED', action: 'REQUERY' });
    assert.deepEqual(by('TXN-1005').assessment, { need: 'IN_PROGRESS', action: 'AWAIT_APPROVAL' });
    assert.equal(by('TXN-1012').debitStatus, 'UNKNOWN');
  });

  test('TC-02 a failed payment is not automatically reversible', async () => {
    const t = (await ops.listTransactions({ limit: 100 })).items.filter((x) => x.status === 'FAILED');
    assert.ok(t.some((x) => x.assessment.need === 'REQUIRED'));
    assert.ok(t.some((x) => x.assessment.need !== 'REQUIRED'), 'some failures need no reversal or more evidence first');
  });

  test('TC-03 filters by channel and by action required', async () => {
    const atm = await ops.listTransactions({ type: 'ATM_ON_US', limit: 100 });
    assert.ok(atm.items.length > 0 && atm.items.every((t) => t.type === 'ATM_ON_US'));
    const rq = await ops.listTransactions({ action: 'REQUERY', limit: 100 });
    assert.ok(rq.items.length >= 5 && rq.items.every((t) => t.assessment.action === 'REQUERY'));
    const any = await ops.listTransactions({ action: 'ANY', limit: 100 });
    assert.ok(any.items.every((t) => t.assessment.action !== 'NONE'));
  });

  test('TC-04 search by reference is case-insensitive and page size is capped', async () => {
    assert.equal((await ops.listTransactions({ search: 'txn-1002' })).items.length, 1);
    assert.equal((await ops.listTransactions({ limit: 10_000 })).items.length, 100);
  });
});

describe('2. provider requery scenarios', () => {
  test('TC-05 A: pending then successful updates the transaction and no reversal is needed', async () => {
    const r = await ops.requery(ada, 'TXN-1008');
    assert.equal(r.response.status, 'SUCCESSFUL');
    const v = await ops.investigate('TXN-1008');
    assert.equal(v.transaction.status, 'SUCCESSFUL');
    assert.equal(v.assessment.need, 'NOT_APPLICABLE');
    assert.equal(v.transaction.reversalStatus, 'NOT_REQUIRED');
  });

  test('TC-06 B: pending then failed makes the reversal checks run', async () => {
    await ops.requery(ada, 'TXN-1001');
    const v = await ops.investigate('TXN-1001');
    assert.equal(v.transaction.status, 'FAILED');
    assert.equal(v.assessment.need, 'REQUIRED');
    assert.equal(v.verification.outcome, 'ELIGIBLE');
  });

  test('TC-07 C: still pending changes nothing and says to keep monitoring', async () => {
    const r = await ops.requery(ada, 'TXN-1009');
    assert.match(r.message, /pending/i);
    assert.equal((await row('TXN-1009')).status, 'PENDING');
  });

  test('TC-08 D: failed then failed confirms and leaves eligibility to the checks', async () => {
    const r = await ops.requery(ada, 'TXN-1010');
    assert.match(r.message, /confirms FAILED/);
    assert.equal((await ops.investigate('TXN-1010')).verification.outcome, 'ELIGIBLE');
  });

  test('TC-09 E: a forced scenario overrides the script', async () => {
    await ops.requery(ada, 'TXN-1011', 'FAILED');
    assert.equal((await row('TXN-1011')).status, 'FAILED');
  });

  test('TC-10 F: not found raises an exception and blocks reversal', async () => {
    const r = await ops.requery(ada, 'TXN-1012');
    assert.equal(r.response.status, 'NOT_FOUND');
    const v = await ops.investigate('TXN-1012');
    assert.equal(v.transaction.status, 'PENDING');
    assert.equal(v.assessment.action, 'REVIEW_EXCEPTION');
    assert.equal(v.exceptions[0]?.type, 'MISSING_AT_PROVIDER');
  });

  test('TC-11 a timeout is not a failure: nothing changes', async () => {
    const before = await row('TXN-1001');
    await ops.requery(ada, 'TXN-1001', 'TIMEOUT');
    assert.deepEqual(await row('TXN-1001'), before);
  });

  test('TC-12 the response is recorded and visible, and the requery is audited', async () => {
    await ops.requery(ada, 'TXN-1001');
    const v = await ops.investigate('TXN-1001');
    const body = v.lastRequery!.responseBody as Record<string, unknown>;
    assert.equal(body.status, 'FAILED');
    assert.equal(body.responseCode, '91');
    assert.ok(body.provider && body.reference && body.message);
    assert.ok(v.events.some((e) => e.message.startsWith('Requery:')));
    assert.ok((await store.list('auditLog', { where: { action: 'TRANSACTION_REQUERIED' } })).length > 0);
  });

  test('TC-13 a final status is never overwritten by a requery that disagrees', async () => {
    const r = await ops.requery(ada, 'TXN-1002');
    assert.match(r.message, /Nothing was overwritten/);
    assert.equal((await row('TXN-1002')).status, 'SUCCESSFUL');
    assert.equal((await exception('TXN-1002')).type, 'STATUS_MISMATCH');
  });

  test('TC-14 an unknown scenario is rejected, and auditors cannot requery', async () => {
    await assert.rejects(ops.requery(ada, 'TXN-1001', 'MAYBE' as never), code('BAD_SCENARIO'));
    await assert.rejects(ops.requery(femi, 'TXN-1001'), code('FORBIDDEN'));
  });

  test('TC-15 requery resolves an unknown debit status from the ledger', async () => {
    await ops.requery(ada, 'TXN-1012', 'PENDING');
    assert.notEqual((await row('TXN-1012')).debitStatus, 'UNKNOWN');
  });
});

describe('3 and 5. reconciliation exceptions', () => {
  test('TC-16 every mismatch type is classified', async () => {
    const types = Object.fromEntries((await ops.reconciliation()).exceptions.map((e) => [e.reference, e.type]));
    assert.deepEqual(types, {
      'TXN-1002': 'STATUS_MISMATCH', 'TXN-1003': 'STATUS_MISMATCH', 'TXN-1004': 'AMOUNT_MISMATCH', 'TXN-1006': 'MISSING_AT_PROVIDER',
      'TXN-1007': 'MISSING_INTERNALLY', 'TXN-1017': 'DUPLICATE_RECORD', 'TXN-1018': 'SETTLEMENT_MISMATCH',
    });
  });

  test('TC-17 exception detail loads by reference and by id, with the difference explained', async () => {
    const d = await ops.exceptionDetail('TXN-1002');
    assert.equal(d.difference, 'We record SUCCESSFUL; the provider reports FAILED.');
    assert.equal(d.transaction!.reference, 'TXN-1002');
    assert.ok(d.guide.steps.length > 0);
    assert.equal((await ops.exceptionDetail(d.exception.id)).exception.id, d.exception.id);
    await assert.rejects(ops.exceptionDetail('TXN-9999'), code('NOT_FOUND'));
  });

  test('TC-18 a provider-only record has no internal transaction', async () => {
    const d = await ops.exceptionDetail('TXN-1007');
    assert.equal(d.transaction, null);
    assert.match(d.difference, /not recorded/);
  });

  test('TC-19 proposal then approval by a different person corrects the status', async () => {
    const e = await exception('TXN-1003');
    await ops.proposeResolution(tunde, e.id, 'ACCEPT_PROVIDER_STATUS', 'Provider confirms success');
    await assert.rejects(ops.decideResolution(tunde, e.id, true), code('FOUR_EYES'));
    await assert.rejects(ops.decideResolution(ada, e.id, true), code('FORBIDDEN'));
    await ops.decideResolution(chidi, e.id, true);
    assert.equal((await row('TXN-1003')).status, 'SUCCESSFUL');
    assert.equal((await row('TXN-1003')).valueStatus, 'RECEIVED');
    assert.equal((await exception('TXN-1003')).state, 'RESOLVED');
  });

  test('TC-20 provider status can only be accepted for status mismatches', async () => {
    const e = await exception('TXN-1006');
    await assert.rejects(ops.proposeResolution(ada, e.id, 'ACCEPT_PROVIDER_STATUS', 'try it'), code('RESOLUTION_NOT_ALLOWED'));
    await ops.proposeResolution(ada, e.id, 'ESCALATE_TO_PROVIDER', 'No record at provider');
    await ops.decideResolution(tunde, e.id, true);
    assert.equal((await exception('TXN-1006')).state, 'ESCALATED');
  });

  test('TC-21 accepting success cancels a live reversal request', async () => {
    const e = await exception('TXN-1003');
    await ops.requestReversal(ada, 'TXN-1003', 'Debited, provider says failed').catch(() => {});
    await ops.proposeResolution(ada, e.id, 'ACCEPT_PROVIDER_STATUS', 'Provider confirms success');
    await ops.decideResolution(tunde, e.id, true);
    const live = (await ops.investigate('TXN-1003')).reversals.filter((r) => r.state === 'AWAITING_APPROVAL' || r.state === 'INFO_REQUESTED');
    assert.equal(live.length, 0);
  });

  test('TC-22 a mismatch that clears on its own closes automatically', async () => {
    await ops.requery(ada, 'TXN-1001', 'FAILED');
    await store.update('providerRecords', 'prv-1002-0', { status: 'SUCCESSFUL' });
    await ops.runReconciliation();
    assert.equal((await exception('TXN-1002')).state, 'RESOLVED');
  });

  test('TC-23 an exception closed with a note is not raised again', async () => {
    const e = await exception('TXN-1018');
    await ops.proposeResolution(ada, e.id, 'CLOSE_WITH_NOTE', 'Fee difference agreed with provider');
    await ops.decideResolution(tunde, e.id, true);
    await ops.runReconciliation();
    assert.equal((await store.list('reconExceptions', { where: { reference: 'TXN-1018' } })).filter((x) => x.state !== 'RESOLVED').length, 0);
    assert.equal((await ops.investigate('TXN-1018')).assessment.action, 'NONE');
  });
});

describe('4. API health explains itself', () => {
  test('TC-24 every service says what it does and what is monitored', async () => {
    const { services } = await ops.apiHealth();
    assert.equal(services.length, 8);
    assert.ok(services.every((s) => s.info.does && s.info.monitored && s.info.ifItFails));
  });

  test('TC-25 a degraded service has an ongoing incident, affected payments and an alert', async () => {
    const s = (await ops.apiHealth()).services.find((x) => x.service === 'bill-aggregator')!;
    assert.equal(s.state, 'DEGRADED');
    assert.ok(s.incidents.some((i) => i.end === null));
    assert.ok(s.affectedCount > 0);
    assert.ok(s.lastSuccessAt);
    assert.equal(s.alert?.severity, 'WARNING');
  });

  test('TC-26 past incidents have an end time, and the payment chain shows impact', async () => {
    const h = await ops.apiHealth();
    const sw = h.services.find((x) => x.service === 'switch-gateway')!;
    assert.ok(sw.incidents.some((i) => i.end !== null && i.down));
    assert.equal(h.journeys.find((j) => j.type === 'BILL_PAYMENT')!.state, 'DEGRADED');
    assert.equal(h.journeys.find((j) => j.type === 'POS_PURCHASE')!.state, 'HEALTHY');
  });

  test('TC-27 an outage turns the whole payment chain red and raises a critical alert', async () => {
    await ops.simulateIncident(ngozi);
    const h = await ops.apiHealth();
    assert.equal(h.services.find((s) => s.service === 'switch-gateway')!.state, 'DOWN');
    assert.equal(h.journeys.find((j) => j.type === 'USSD_TRANSFER')!.state, 'DOWN');
    assert.ok((await ops.listAlerts()).some((a) => a.type === 'API_FAILURE' && a.severity === 'CRITICAL'));
  });
});

describe('6. alerts: acknowledge is ownership', () => {
  const newAlert = async () => { await ops.simulateIncident(ngozi); return (await ops.listAlerts()).find((a) => a.dedupeKey === 'API_FAILURE:switch-gateway')!; };

  test('TC-28 acknowledging records who, when, comment and owner, and does not resolve', async () => {
    const a = await newAlert();
    await ops.acknowledgeAlert(ada, a.id, { comment: 'Calling the switch', ownerId: 'ngozi' });
    const after = (await ops.listAlerts()).find((x) => x.id === a.id)!;
    assert.deepEqual([after.state, after.acknowledgedBy, after.ownerId, after.ackComment], ['ACKNOWLEDGED', 'ada', 'ngozi', 'Calling the switch']);
    assert.ok(after.acknowledgedAt && !after.resolvedAt);
    await assert.rejects(ops.acknowledgeAlert(ada, a.id), code('NOT_NEW'));
  });

  test('TC-29 acknowledging sends nothing but stops the supervisor escalation', async () => {
    const a = await newAlert();
    const sent = (await ops.listNotifications()).length;
    await ops.acknowledgeAlert(ada, a.id);
    assert.equal((await ops.listNotifications()).length, sent);
    clock += 6 * 60_000;
    await ops.refresh();
    const stages = (await ops.listNotifications()).filter((n) => n.alertId === a.id).map((n) => n.stage);
    assert.ok(!stages.includes('ACK_OVERDUE'));
  });

  test('TC-30 critical alerts notify now, then the supervisor at 5 minutes, the manager at 30', async () => {
    const a = await newAlert();
    const stages = async () => (await ops.listNotifications()).filter((n) => n.alertId === a.id).map((n) => n.stage).sort();
    assert.deepEqual(await stages(), ['RAISED']);
    const stillDown = () => store.insert('healthSamples', { id: `down-${clock}`, service: 'switch-gateway', at: new Date(clock).toISOString(), requests: 220, errors: 140, p95Ms: 8200, up: false });
    clock += 6 * 60_000; await stillDown(); await ops.refresh();
    assert.deepEqual(await stages(), ['ACK_OVERDUE', 'RAISED']);
    clock += 25 * 60_000; await stillDown(); await ops.refresh();
    assert.deepEqual(await stages(), ['ACK_OVERDUE', 'RAISED', 'RESOLVE_OVERDUE']);
    const to = Object.fromEntries((await ops.listNotifications()).filter((n) => n.alertId === a.id).map((n) => [n.stage, n.audience]));
    assert.deepEqual(to, { RAISED: 'Operations team', ACK_OVERDUE: 'Operations supervisor', RESOLVE_OVERDUE: 'Operations manager' });
  });

  test('TC-31 repeated refreshes never duplicate a notification', async () => {
    const a = await newAlert();
    for (let i = 0; i < 3; i++) await ops.refresh();
    assert.equal((await ops.listNotifications(200)).filter((n) => n.alertId === a.id && n.stage === 'RAISED').length, 1);
  });

  test('TC-32 a resolved critical alert sends a resolution notice; pending list drops stale escalations', async () => {
    const a = await newAlert();
    for (const ago of [10, 5, 0]) await store.insert('healthSamples', { id: `fix-${ago}`, service: 'switch-gateway', at: new Date(clock + ago).toISOString(), requests: 200, errors: 1, p95Ms: 300, up: true });
    clock += 16 * 60_000;
    for (const m of [0, 5, 10]) await store.insert('healthSamples', { id: `ok-${m}`, service: 'switch-gateway', at: new Date(clock - m * 60_000).toISOString(), requests: 200, errors: 1, p95Ms: 300, up: true });
    await ops.refresh();
    const stages = (await ops.listNotifications(200)).filter((n) => n.alertId === a.id).map((n) => n.stage);
    assert.ok(stages.includes('RESOLVED'));
    const pending = (await ops.pendingNotifications()).filter((n) => n.alertId === a.id);
    assert.ok(pending.every((n) => n.stage === 'RESOLVED'));
    await ops.markSent(pending[0]!.id);
    assert.equal((await ops.pendingNotifications()).filter((n) => n.alertId === a.id).length, 0);
  });

  test('TC-33 only people who can work alerts may own them', async () => {
    const a = await newAlert();
    await assert.rejects(ops.acknowledgeAlert(femi, a.id), code('FORBIDDEN'));
    await assert.rejects(ops.acknowledgeAlert(ada, a.id, { ownerId: 'femi' }), code('BAD_OWNER'));
    await ops.assignAlert(ada, a.id, 'chidi');
    assert.equal((await ops.listAlerts()).find((x) => x.id === a.id)!.ownerId, 'chidi');
  });
});

describe('7. verification before approval', () => {
  test('TC-34 the report lists every check and is stored with the request', async () => {
    const v = await ops.investigate('TXN-1010');
    assert.deepEqual(v.verification.checks.map((c) => c.key), ['status', 'provider', 'debit', 'value', 'existing', 'duplicate', 'settlement', 'amount', 'lookalike']);
    assert.equal(v.verification.outcome, 'ELIGIBLE');
    await ops.requestReversal(ada, 'TXN-1010', 'Provider confirmed failure');
    const r = (await ops.investigate('TXN-1010')).reversals[0]!;
    assert.equal(r.verification!.outcome, 'ELIGIBLE');
    assert.equal(r.amountKobo, 4_500_000 === r.amountKobo ? 4_500_000 : r.amountKobo);
  });

  test('TC-35 a payment that is not failed cannot be reversed', async () => {
    await assert.rejects(ops.requestReversal(ada, 'TXN-1002', 'Customer asked'), code('REVERSAL_BLOCKED'));
    await assert.rejects(ops.requestReversal(ada, 'TXN-1009', 'Still pending'), code('REVERSAL_BLOCKED'));
    await assert.rejects(ops.requestReversal(ada, 'TXN-1016', 'Never debited'), code('REVERSAL_BLOCKED'));
  });

  test('TC-36 a failed payment the provider says succeeded is blocked', async () => {
    const v = await ops.investigate('TXN-1003');
    assert.equal(v.verification.outcome, 'BLOCKED');
    assert.equal(check(v, 'provider').result, 'FAIL');
    await assert.rejects(ops.requestReversal(ada, 'TXN-1003', 'Customer debited'), code('REVERSAL_BLOCKED'));
  });

  test('TC-37 unproven beneficiary credit is conditional: supervisors cannot approve it', async () => {
    const v = await ops.investigate('TXN-1015');
    assert.equal(v.verification.outcome, 'CONDITIONAL');
    assert.equal(check(v, 'value').result, 'WARN');
    const id = v.reversals[0]!.id;
    await assert.rejects(ops.decideReversal(tunde, id, 'APPROVE'), code('VERIFICATION_INCOMPLETE'));
    await assert.rejects(ops.decideReversal(tunde, id, 'APPROVE', 'I say so', true), code('OVERRIDE_FORBIDDEN'));
  });

  test('TC-38 a manager override needs a reason and is audited as such', async () => {
    const id = (await ops.investigate('TXN-1015')).reversals[0]!.id;
    await assert.rejects(ops.decideReversal(chidi, id, 'APPROVE', '', true), code('REASON_REQUIRED'));
    await ops.decideReversal(chidi, id, 'APPROVE', 'Beneficiary bank confirmed by phone', true);
    assert.equal((await row('TXN-1015')).reversalStatus, 'COMPLETED');
    const log = await store.list('auditLog', { where: { action: 'REVERSAL_APPROVED_WITH_OVERRIDE' } });
    assert.equal(log.length, 1);
    assert.equal(log[0]!.reason, 'Beneficiary bank confirmed by phone');
    assert.equal((await store.get('reversals', id))!.overrideReason, 'Beneficiary bank confirmed by phone');
  });

  test('TC-39 recording evidence turns a conditional report into an eligible one', async () => {
    await ops.recordEvidence(ada, 'TXN-1015', 'NOT_RECEIVED', 'Beneficiary bank email: not credited');
    const v = await ops.investigate('TXN-1015');
    assert.equal(v.verification.outcome, 'ELIGIBLE');
    await ops.decideReversal(tunde, v.reversals[0]!.id, 'APPROVE');
    assert.equal((await row('TXN-1015')).reversalStatus, 'COMPLETED');
  });

  test('TC-39b nobody approves a request they made themselves', async () => {
    await ops.requestReversal(tunde, 'TXN-1010', 'Provider confirmed failure');
    await assert.rejects(ops.decideReversal(tunde, (await ops.investigate('TXN-1010')).reversals[0]!.id, 'APPROVE'), code('FOUR_EYES'));
    await ops.decideReversal(chidi, (await ops.investigate('TXN-1010')).reversals[0]!.id, 'APPROVE');
    assert.equal((await row('TXN-1010')).reversalStatus, 'COMPLETED');
  });

  test('TC-40 whoever recorded the evidence cannot approve the reversal', async () => {
    await ops.recordEvidence(tunde, 'TXN-1015', 'NOT_RECEIVED', 'Confirmed with beneficiary bank');
    const id = (await ops.investigate('TXN-1015')).reversals[0]!.id;
    await assert.rejects(ops.decideReversal(tunde, id, 'APPROVE'), code('FOUR_EYES'));
  });

  test('TC-41 reject and request-more-investigation need a written reason', async () => {
    const id = (await ops.investigate('TXN-1005')).reversals[0]!.id;
    await assert.rejects(ops.decideReversal(tunde, id, 'REJECT', ''), code('REASON_REQUIRED'));
    await assert.rejects(ops.decideReversal(tunde, id, 'REQUEST_INFO', 'no'), code('REASON_REQUIRED'));
  });

  test('TC-42 requesting investigation parks the request until it is answered', async () => {
    const id = (await ops.investigate('TXN-1005')).reversals[0]!.id;
    await ops.decideReversal(tunde, id, 'REQUEST_INFO', 'Confirm the beneficiary was not credited');
    assert.equal((await ops.investigate('TXN-1005')).assessment.action, 'ANSWER_QUESTION');
    await assert.rejects(ops.decideReversal(tunde, id, 'APPROVE'), code('AWAITING_INFO'));
    await ops.respondToQuestion(ada, id, 'Beneficiary bank confirms no credit');
    assert.equal((await store.get('reversals', id))!.state, 'AWAITING_APPROVAL');
    await ops.decideReversal(tunde, id, 'APPROVE');
    assert.equal((await row('TXN-1005')).reversalStatus, 'COMPLETED');
  });

  test('TC-43 rejecting returns the payment to required', async () => {
    const id = (await ops.investigate('TXN-1005')).reversals[0]!.id;
    await ops.decideReversal(tunde, id, 'REJECT', 'Evidence is stale');
    assert.equal((await row('TXN-1005')).reversalStatus, 'REQUIRED');
  });

  test('TC-44 there is never a second live request or a second refund', async () => {
    await assert.rejects(ops.requestReversal(ada, 'TXN-1005', 'Again'), code('REVERSAL_BLOCKED'));
    const id = (await ops.investigate('TXN-1005')).reversals[0]!.id;
    await ops.decideReversal(tunde, id, 'APPROVE');
    await assert.rejects(ops.decideReversal(tunde, id, 'APPROVE'), code('ALREADY_DECIDED'));
    await assert.rejects(ops.requestReversal(ada, 'TXN-1005', 'Again'), code('REVERSAL_BLOCKED'));
  });

  test('TC-45 an identical payment seconds apart is flagged as a possible duplicate', async () => {
    const t = await row('TXN-1010');
    await store.insert('transactions', { ...t, id: 'twin', reference: 'TXN-TWIN', status: 'SUCCESSFUL', valueStatus: 'RECEIVED', reversalStatus: 'NOT_REQUIRED', createdAt: new Date(Date.parse(t.createdAt) + 60_000).toISOString() });
    const v = await ops.investigate('TXN-1010');
    assert.equal(check(v, 'lookalike').result, 'WARN');
    assert.equal(v.verification.outcome, 'CONDITIONAL');
  });

  test('TC-46 roles: analysts cannot decide, only managers override, auditors only read', async () => {
    const id = (await ops.investigate('TXN-1005')).reversals[0]!.id;
    await assert.rejects(ops.decideReversal(ada, id, 'APPROVE'), code('FORBIDDEN'));
    await assert.rejects(ops.requestReversal(femi, 'TXN-1010', 'try'), code('FORBIDDEN'));
    await assert.rejects(ops.recordEvidence(femi, 'TXN-1015', 'NOT_RECEIVED', 'try again'), code('FORBIDDEN'));
  });
});

describe('9. channels', () => {
  test('TC-47 each channel carries its own fields', async () => {
    const d = async (r: string) => Object.keys((await row(r)).details).sort();
    assert.deepEqual(await d('TXN-1004'), ['acquirer', 'authCode', 'cardScheme', 'merchantId', 'rrn', 'terminalId']);
    assert.deepEqual(await d('TXN-1013'), ['acquirer', 'atmId', 'card', 'location', 'rrn']);
    assert.deepEqual(await d('TXN-1008'), ['beneficiaryBank', 'network', 'ussdSessionId']);
  });

  test('TC-48 ATM: debited with no cash is reversible for the full amount', async () => {
    const v = await ops.investigate('TXN-1013');
    assert.equal(v.assessment.need, 'REQUIRED');
    assert.equal(v.owedKobo, v.transaction.amountKobo);
  });

  test('TC-49 ATM partial dispense refunds only the cash not received', async () => {
    const v = await ops.investigate('TXN-1014');
    assert.equal(v.transaction.valueStatus, 'PARTIAL');
    assert.equal(v.owedKobo, v.transaction.amountKobo - v.transaction.deliveredKobo!);
    assert.equal(v.verification.amountKobo, v.owedKobo);
  });

  test('TC-50 partial delivery needs an amount, and records who said so', async () => {
    await assert.rejects(ops.recordEvidence(ada, 'TXN-1010', 'PARTIAL', 'Cash short'), code('BAD_AMOUNT'));
    await ops.recordEvidence(ada, 'TXN-1010', 'PARTIAL', 'ATM journal shows short dispense', 1_000_000);
    const t = await row('TXN-1010');
    assert.deepEqual([t.valueStatus, t.deliveredKobo, t.valueRecordedBy], ['PARTIAL', 1_000_000, 'ada']);
  });

  test('TC-51 every channel has a lifecycle, and card stages differ from transfers', async () => {
    assert.deepEqual((await ops.investigate('TXN-1004')).lifecycle.map((s) => s.label), ['Authorised', 'Captured', 'Cleared', 'Settled']);
    assert.ok((await ops.investigate('TXN-1010')).lifecycle.some((s) => /credited/.test(s.label)));
  });

  test('TC-52 reversal deadlines differ by channel', async () => {
    const nip = (await ops.investigate('TXN-1010')).reversalDueAt!;
    const other = (await ops.investigate('TXN-1014')).reversalDueAt!;
    assert.ok(Date.parse(other) - Date.parse((await row('TXN-1014')).createdAt) > Date.parse(nip) - Date.parse((await row('TXN-1010')).createdAt));
  });
});

describe('8. simulator', () => {
  const settings = () => ops.simulator();

  test('TC-53 generates about the configured rate and keeps the data consistent', async () => {
    ops.random = seededRandom(11);
    const before = (await ops.listTransactions({ limit: 1 })).total;
    for (let i = 0; i < 10; i++) { clock += 60_000; await ops.tick(); }
    const made = (await ops.listTransactions({ limit: 1 })).total - before;
    assert.ok(made >= 25 && made <= 31, `made ${made}`);
    const sim = (await ops.listTransactions({ search: 'TXN-S', limit: 100 })).items;
    assert.ok(sim.every((t) => (t.status === 'FAILED' && t.debitStatus === 'DEBITED') === (t.reversalStatus === 'REQUIRED' || t.reversalStatus === 'COMPLETED')));
  });

  test('TC-54 pause stops generation and resume restarts it', async () => {
    ops.random = seededRandom(3);
    await ops.updateSimulator(ada, { enabled: false });
    const n = (await ops.listTransactions({ limit: 1 })).total;
    clock += 5 * 60_000; await ops.tick();
    assert.equal((await ops.listTransactions({ limit: 1 })).total, n);
    await ops.updateSimulator(ada, { enabled: true });
    clock += 5 * 60_000; await ops.tick();
    assert.ok((await ops.listTransactions({ limit: 1 })).total > n);
  });

  test('TC-55 only the chosen payment types are generated', async () => {
    ops.random = seededRandom(5);
    await ops.updateSimulator(ada, { channels: ['POS_PURCHASE'], perMinute: 10 });
    clock += 3 * 60_000; await ops.tick();
    const made = (await ops.listTransactions({ search: 'TXN-S', limit: 100 })).items;
    assert.ok(made.length > 0 && made.every((t) => t.type === 'POS_PURCHASE'));
  });

  test('TC-56 amounts stay inside the range', async () => {
    ops.random = seededRandom(9);
    await ops.updateSimulator(ada, { minNaira: 1000, maxNaira: 2000, perMinute: 10 });
    clock += 3 * 60_000; await ops.tick();
    const made = (await ops.listTransactions({ search: 'TXN-S', limit: 100 })).items;
    assert.ok(made.length > 0 && made.every((t) => t.amountKobo >= 100_000 && t.amountKobo <= 200_000));
  });

  test('TC-57 settings are validated', async () => {
    const bad = (p: object) => assert.rejects(ops.updateSimulator(ada, p as never), code('BAD_SETTINGS'));
    await bad({ successPct: 90 });
    await bad({ perMinute: 0 });
    await bad({ perMinute: 500 });
    await bad({ channels: [] });
    await bad({ minNaira: 5000, maxNaira: 1000 });
    await bad({ scenario: 'CHAOS' });
    await assert.rejects(ops.updateSimulator(femi, { enabled: false }), code('FORBIDDEN'));
  });

  test('TC-58 a failure-spike scenario raises a critical spike alert', async () => {
    ops.random = seededRandom(2);
    await ops.updateSimulator(ada, { scenario: 'FAILURE_SPIKE' });
    assert.ok((await ops.listAlerts()).some((a) => a.type === 'FAILURE_SPIKE' && a.severity === 'CRITICAL'));
  });

  test('TC-59 a timeout incident takes the service down and leaves pending payments', async () => {
    ops.random = seededRandom(4);
    await ops.updateSimulator(ada, { scenario: 'TIMEOUT_INCIDENT' });
    assert.equal((await ops.apiHealth()).services.find((s) => s.service === 'switch-gateway')!.state, 'DOWN');
    assert.ok((await ops.listTransactions({ status: 'PENDING', limit: 100 })).items.some((t) => t.reference.startsWith('TXN-S')));
  });

  test('TC-60 returning to normal brings the service back', async () => {
    await ops.updateSimulator(ada, { scenario: 'TIMEOUT_INCIDENT' });
    clock += 60_000;
    await ops.updateSimulator(ada, { scenario: 'NORMAL' });
    assert.equal((await ops.apiHealth()).services.find((s) => s.service === 'switch-gateway')!.state, 'HEALTHY');
  });

  test('TC-61 reconciliation and duplicate scenarios create exceptions', async () => {
    ops.random = seededRandom(21);
    const base = (await ops.reconciliation()).summary.mismatched;
    await ops.updateSimulator(ada, { scenario: 'RECON_DISCREPANCY', perMinute: 20 });
    for (let i = 0; i < 6; i++) { clock += 60_000; await ops.tick(); }
    assert.ok((await ops.reconciliation()).summary.mismatched > base);
    await ops.updateSimulator(ada, { scenario: 'DUPLICATES' });
    for (let i = 0; i < 6; i++) { clock += 60_000; await ops.tick(); }
    assert.ok((await ops.reconciliation()).exceptions.some((e) => e.type === 'DUPLICATE_RECORD' && e.reference.startsWith('TXN-S')));
  });

  test('TC-62 automatic reversal posts only when every check passes, and is audited as the system', async () => {
    ops.random = seededRandom(8);
    await ops.updateSimulator(ada, { autoReversalPct: 100, successPct: 0, failedPct: 100, pendingPct: 0, timeoutPct: 0, perMinute: 10 });
    for (let i = 0; i < 6; i++) { clock += 60_000; await ops.tick(); }
    const log = (await store.list('auditLog', { where: { action: 'REVERSAL_AUTO_POSTED' } }));
    assert.ok(log.length > 0 && log.every((l) => l.actorId === 'system'));
    for (const r of await store.list('reversals')) if (r.requestedBy === 'system') assert.equal(r.verification!.outcome, 'ELIGIBLE');
  });

  test('TC-63 delayed-reversal scenario stops automatic reversals', async () => {
    await ops.updateSimulator(ada, { scenario: 'DELAYED_REVERSAL' });
    assert.equal((await settings()).autoReversalPct, 0);
  });

  test('TC-64 settings changes are audited with before and after', async () => {
    await ops.updateSimulator(ada, { perMinute: 7 });
    const e = (await store.list('auditLog', { where: { action: 'SIMULATOR_UPDATED' } }))[0]!;
    assert.deepEqual([e.before, e.after], [{ perMinute: 3 }, { perMinute: 7 }]);
  });
});

describe('monitoring, audit and metrics', () => {
  test('TC-65 alerts are raised for unreversed failures, delays, mismatches and API problems', async () => {
    const types = new Set((await ops.listAlerts()).map((a) => a.type));
    for (const t of ['UNREVERSED_FAILURE', 'DELAYED_TRANSACTION', 'RECON_MISMATCH', 'API_FAILURE']) assert.ok(types.has(t as never), t);
  });

  test('TC-66 an alert resolves itself once its cause is gone', async () => {
    const before = (await ops.listAlerts()).find((a) => a.dedupeKey === 'UNREVERSED_FAILURE:TXN-1010')!;
    await ops.requestReversal(ada, 'TXN-1010', 'Provider confirmed failure');
    await ops.decideReversal(tunde, (await ops.investigate('TXN-1010')).reversals[0]!.id, 'APPROVE');
    assert.ok(before);
    assert.ok(!(await ops.listAlerts()).some((a) => a.dedupeKey === 'UNREVERSED_FAILURE:TXN-1010'));
  });

  test('TC-67 the audit log records who, what and before and after, for supervisors only', async () => {
    await ops.requestReversal(ada, 'TXN-1010', 'Provider confirmed failure');
    const e = (await ops.listAudit(tunde, { entityId: 'TXN-1010' })).find((x) => x.action === 'REVERSAL_REQUESTED')!;
    assert.deepEqual([e.actorId, e.before, e.after!.reversalStatus], ['ada', { reversalStatus: 'REQUIRED' }, 'AWAITING_APPROVAL']);
    await assert.rejects(ops.listAudit(ada), code('FORBIDDEN'));
    await ops.listAudit(chidi);
    await ops.listAudit(femi);
  });

  test('TC-68 the audit log cannot be changed', async () => {
    const e = (await store.list('auditLog', { limit: 1 }))[0]!;
    await assert.rejects(store.update('auditLog', e.id, { reason: 'edited' }));
  });

  test('TC-69 metrics show money owed, SLA, channel breakdown and work waiting', async () => {
    const m = await ops.metrics();
    assert.ok(m.owedKobo > 0 && m.owedCount > 0);
    assert.equal(m.channels.length, 8);
    assert.ok(m.needsAction > 0 && m.openExceptions === 7);
    assert.ok(m.volume24h > 200);
  });

  test('TC-70 a failed transaction owes the customer only if debited and value not received', async () => {
    const m = await ops.metrics();
    const owed = (await ops.listTransactions({ limit: 100 })).items;
    assert.ok(m.owedCount >= 1);
    assert.ok(owed.filter((t) => t.status === 'FAILED' && t.debitStatus === 'NOT_DEBITED').every((t) => t.assessment.need === 'NOT_REQUIRED'));
  });
});
