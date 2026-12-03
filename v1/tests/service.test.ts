// Business-rule tests. They run against the in-memory store by default,
// and against PostgreSQL when TEST_DATABASE_URL is set (that database is wiped).
import assert from 'node:assert/strict';
import { after, beforeEach, describe, test } from 'node:test';
import { OpsService } from '../shared/service.ts';
import { buildSeed } from '../shared/seed.ts';
import { MemoryStore, type Store } from '../shared/store.ts';
import { USERS } from '../shared/users.ts';

const [ada, tunde, ngozi, femi] = USERS as [typeof USERS[0], typeof USERS[0], typeof USERS[0], typeof USERS[0]];
const NOW = Date.parse('2026-11-30T12:00:00.000Z');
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
const alert = async (key: string) => (await ops.listAlerts()).find((a) => a.dedupeKey === key);

describe('transaction monitoring', () => {
  test('TC-01 filters by status and returns newest first', async () => {
    const { items, total } = await ops.listTransactions({ status: 'PENDING' });
    assert.equal(total, 2);
    assert.deepEqual(items.map((t) => t.reference), ['TXN-1008', 'TXN-1001']);
  });

  test('TC-02 searches by reference and caps page size', async () => {
    assert.equal((await ops.listTransactions({ search: 'txn-1002' })).items.length, 1);
    assert.equal((await ops.listTransactions({ limit: 10_000 })).items.length, 100);
  });

  test('TC-03 investigation shows timeline, API response and reversal blocker', async () => {
    const view = await ops.investigate('txn-1001');
    assert.ok(view.events.length >= 3);
    assert.equal(view.apiCalls[0]!.httpStatus, 504);
    assert.match(view.reversalBlocker!, /Requery/);
  });
});

describe('requery and reversal', () => {
  test('TC-04 a timed-out transaction cannot be reversed', async () => {
    await assert.rejects(ops.requestReversal(ada, 'txn-1001', 'Customer complained'), code('REVERSAL_BLOCKED'));
  });

  test('TC-05 requery turns a timeout into a confirmed failure that needs reversal', async () => {
    await ops.requery(ada, 'txn-1001');
    const { transaction, reversalBlocker } = await ops.investigate('txn-1001');
    assert.equal(transaction.status, 'FAILED');
    assert.equal(transaction.reversalStatus, 'REQUIRED');
    assert.equal(reversalBlocker, null);
    assert.equal((await exception('TXN-1001')).state, 'RESOLVED');
    assert.equal(await alert('DELAYED_TRANSACTION:TXN-1001'), undefined);
  });

  test('TC-06 requester cannot approve their own reversal', async () => {
    await ops.requery(tunde, 'txn-1001');
    const r = await ops.requestReversal(tunde, 'txn-1001', 'Provider confirmed failure');
    await assert.rejects(ops.decideReversal(tunde, r.id, true), code('FOUR_EYES'));
  });

  test('TC-07 an analyst cannot approve a reversal', async () => {
    await assert.rejects(ops.decideReversal(ada, 'rev-1005', true), code('FORBIDDEN'));
  });

  test('TC-08 supervisor approval completes the reversal once and clears the alert', async () => {
    assert.ok(await alert('UNREVERSED_FAILURE:TXN-1005'));
    await ops.decideReversal(tunde, 'rev-1005', true);
    assert.equal((await ops.investigate('txn-1005')).transaction.reversalStatus, 'COMPLETED');
    assert.equal(await alert('UNREVERSED_FAILURE:TXN-1005'), undefined);
    await assert.rejects(ops.decideReversal(tunde, 'rev-1005', true), code('ALREADY_DECIDED'));
    await assert.rejects(ops.requestReversal(ada, 'txn-1005', 'Try again please'), code('REVERSAL_BLOCKED'));
  });

  test('TC-09 two approvals at the same moment post only one reversal', async () => {
    const results = await Promise.allSettled([ops.decideReversal(tunde, 'rev-1005', true), ops.decideReversal(tunde, 'rev-1005', true)]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  });

  test('TC-10 rejecting needs a reason and reopens the reversal', async () => {
    await assert.rejects(ops.decideReversal(tunde, 'rev-1005', false, ''), code('REASON_REQUIRED'));
    await ops.decideReversal(tunde, 'rev-1005', false, 'Need provider evidence');
    assert.equal((await ops.investigate('txn-1005')).transaction.reversalStatus, 'REQUIRED');
    await ops.requestReversal(ada, 'txn-1005', 'Evidence attached to ticket');
  });

  test('TC-11 reversal is blocked while the provider reports success', async () => {
    await assert.rejects(ops.requestReversal(ada, 'txn-1003', 'Customer complained'), code('REVERSAL_BLOCKED'));
  });
});

describe('reconciliation', () => {
  test('TC-12 detects all four mismatch types', async () => {
    const { exceptions } = await ops.reconciliation();
    assert.deepEqual(new Set(exceptions.map((e) => e.type)),
      new Set(['STATUS_MISMATCH', 'AMOUNT_MISMATCH', 'MISSING_AT_PROVIDER', 'MISSING_INTERNALLY']));
  });

  test('TC-13 running reconciliation twice creates no duplicates', async () => {
    assert.equal((await ops.runReconciliation()).created, 0);
  });

  test('TC-14 accepting provider status corrects the transaction after approval only', async () => {
    const e = await exception('TXN-1002');
    await ops.proposeResolution(ada, e.id, 'ACCEPT_PROVIDER_STATUS', 'Provider report confirms failure');
    assert.equal((await ops.investigate('txn-1002')).transaction.status, 'SUCCESSFUL');
    await ops.decideResolution(tunde, e.id, true);
    const { transaction } = await ops.investigate('txn-1002');
    assert.equal(transaction.status, 'FAILED');
    assert.equal(transaction.reversalStatus, 'REQUIRED');
  });

  test('TC-15 provider status cannot be accepted for an amount mismatch', async () => {
    await ops.decideResolution(tunde, 'exc-1004', false, 'Propose again with evidence');
    await assert.rejects(ops.proposeResolution(ada, 'exc-1004', 'ACCEPT_PROVIDER_STATUS', 'Use their amount'), code('RESOLUTION_NOT_ALLOWED'));
  });

  test('TC-16 an escalated exception stays unresolved', async () => {
    await ops.decideResolution(tunde, 'exc-1004', true);
    assert.equal((await exception('TXN-1004')).state, 'ESCALATED');
  });

  test('TC-17 a difference closed with a note is not raised again', async () => {
    const e = await exception('TXN-1006');
    await ops.proposeResolution(ada, e.id, 'CLOSE_WITH_NOTE', 'Confirmed on the ATM journal');
    await ops.decideResolution(tunde, e.id, true);
    assert.equal((await ops.runReconciliation()).created, 0);
    assert.equal((await exception('TXN-1006')).state, 'RESOLVED');
  });

  test('TC-18 proposer cannot approve their own proposal', async () => {
    const e = await exception('TXN-1006');
    await ops.proposeResolution(tunde, e.id, 'CLOSE_WITH_NOTE', 'Checked the journal');
    await assert.rejects(ops.decideResolution(tunde, e.id, true), code('FOUR_EYES'));
  });
});

describe('API health and alerts', () => {
  test('TC-19 flags a slow service as degraded', async () => {
    const { services } = await ops.apiHealth();
    assert.equal(services.find((s) => s.service === 'bill-aggregator')!.state, 'DEGRADED');
    assert.ok(services.find((s) => s.service === 'switch-gateway')!.uptimePct < 100);
    assert.ok(await alert('API_FAILURE:bill-aggregator'));
  });

  test('TC-20 a simulated outage raises spike and service-down alerts', async () => {
    await ops.simulateIncident(ngozi);
    assert.equal((await alert('API_FAILURE:switch-gateway'))!.severity, 'CRITICAL');
    assert.ok(await alert('FAILURE_SPIKE:NIP_TRANSFER'));
  });

  test('TC-21 a warning that passes its deadline escalates and is queued for notification again', async () => {
    await ops.requery(ada, 'txn-1001');
    const warning = (await alert('UNREVERSED_FAILURE:TXN-1001'))!;
    assert.equal(warning.severity, 'WARNING');
    await ops.acknowledgeAlert(ada, warning.id);
    clock = NOW + 11 * 60_000;
    await ops.evaluateAlerts();
    const critical = (await alert('UNREVERSED_FAILURE:TXN-1001'))!;
    assert.equal(critical.severity, 'CRITICAL');
    assert.equal(critical.state, 'OPEN');
    assert.ok((await ops.pendingNotifications()).some((a) => a.id === critical.id));
  });

  test('TC-22 a notified alert is not sent twice', async () => {
    const first = (await ops.pendingNotifications())[0]!;
    await ops.markNotified(first.id);
    await ops.evaluateAlerts();
    assert.ok(!(await ops.pendingNotifications()).some((a) => a.id === first.id));
  });
});

describe('audit log', () => {
  test('TC-23 records actor, time, and before and after values', async () => {
    await ops.decideReversal(tunde, 'rev-1005', true, 'Verified');
    const [entry] = (await ops.listAudit(femi, { entityId: 'TXN-1005' })).filter((a) => a.action === 'REVERSAL_APPROVED');
    assert.equal(entry!.actorId, 'tunde');
    assert.equal(entry!.at, new Date(NOW).toISOString());
    assert.deepEqual(entry!.before, { reversalStatus: 'AWAITING_APPROVAL' });
    assert.deepEqual(entry!.after, { reversalStatus: 'COMPLETED' });
  });

  test('TC-24 only supervisors and auditors can read it; auditors cannot act', async () => {
    await assert.rejects(ops.listAudit(ada), code('FORBIDDEN'));
    await assert.rejects(ops.requery(femi, 'txn-1001'), code('FORBIDDEN'));
  });

  test('TC-25 entries cannot be edited', async () => {
    await assert.rejects(store.update('auditLog', 'aud-seed-1', { reason: 'changed' }), /append-only/);
  });

  test('TC-26 a failed action leaves no partial change behind', async () => {
    const before = await store.count('auditLog');
    await ops.requery(ada, 'txn-1001');
    const afterOne = await store.count('auditLog');
    assert.ok(afterOne > before);
    await assert.rejects(ops.requery(ada, 'txn-1001'), code('NOT_PENDING'));
    assert.equal(await store.count('auditLog'), afterOne);
  });
});
