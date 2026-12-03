import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { createApp } from '../server/app.ts';
import { signToken, verifyToken } from '../server/auth.ts';
import { buildSeed } from '../shared/seed.ts';
import { OpsService } from '../shared/service.ts';
import { MemoryStore } from '../shared/store.ts';

const config = { jwtSecret: 'test-secret', demoPassword: 'demo-pass', serviceKey: 'svc-key', allowSimulation: false };
const ops = new OpsService(new MemoryStore(buildSeed(Date.now())));
const app = createApp(ops, config);
let base = '';

before(async () => {
  await ops.refresh();
  await new Promise<void>((r) => app.listen(0, r));
  base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
after(() => { app.close(); });

async function call(path: string, init: RequestInit = {}, token?: string) {
  const res = await fetch(base + path, { ...init, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers } });
  return { status: res.status, body: (await res.json()) as any };
}
const login = async (userId: string) =>
  (await call('/api/auth/login', { method: 'POST', body: JSON.stringify({ userId, password: config.demoPassword }) })).body.token as string;
const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

describe('REST API', () => {
  test('TC-27 rejects requests without a valid token', async () => {
    assert.equal((await call('/api/transactions')).status, 401);
    assert.equal((await call('/api/transactions', {}, 'a.b.c')).status, 401);
  });

  test('TC-28 rejects a wrong password', async () => {
    assert.equal((await call('/api/auth/login', post({ userId: 'ada', password: 'nope' }))).status, 401);
  });

  test('TC-29 rejects expired and tampered tokens', () => {
    const old = signToken('ada', 's', 60, Date.now() - 120_000);
    assert.equal(verifyToken(old, 's'), null);
    const [h, , sig] = signToken('ada', 's').split('.');
    const forged = Buffer.from(JSON.stringify({ sub: 'tunde', exp: 9999999999 })).toString('base64url');
    assert.equal(verifyToken(`${h}.${forged}.${sig}`, 's'), null);
  });

  test('TC-30 lists transactions and investigates one', async () => {
    const token = await login('ada');
    const list = await call('/api/transactions?status=PENDING', {}, token);
    assert.ok(list.body.total >= 5);
    assert.ok(list.body.items.every((t: any) => t.assessment));
    assert.equal((await call('/api/transactions/TXN-1001', {}, token)).body.transaction.reference, 'TXN-1001');
    assert.equal((await call('/api/transactions/none', {}, token)).status, 404);
  });

  test('TC-71 enforces roles and validates bodies', async () => {
    const analyst = await login('ada');
    const supervisor = await login('tunde');
    assert.equal((await call('/api/reversals/rev-1005/decision', post({ decision: 'APPROVE' }), analyst)).status, 403);
    assert.equal((await call('/api/reversals/rev-1005/decision', post({ decision: 'MAYBE' }), supervisor)).status, 400);
    assert.equal((await call('/api/reversals/rev-1005/decision', post({ decision: 'APPROVE', override: 'yes' }), supervisor)).status, 400);
    assert.equal((await call('/api/reversals/rev-1005/decision', { method: 'POST', body: '{bad' }, supervisor)).status, 400);
    assert.equal((await call('/api/audit', {}, analyst)).status, 403);
    assert.equal((await call('/api/audit', {}, supervisor)).status, 200);
  });

  test('TC-72 reconciliation detail is addressable by reference', async () => {
    const token = await login('ada');
    const res = await call('/api/reconciliation/TXN-1002', {}, token);
    assert.equal(res.status, 200);
    assert.equal(res.body.exception.type, 'STATUS_MISMATCH');
    assert.equal((await call('/api/reconciliation/TXN-0000', {}, token)).status, 404);
  });

  test('TC-73 reversal blockers come back as 409 with a reason', async () => {
    const res = await call('/api/transactions/TXN-1003/reversals', post({ reason: 'Customer debited' }), await login('ada'));
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'REVERSAL_BLOCKED');
  });

  test('TC-74 acknowledging takes a comment and owner; notifications are listed', async () => {
    const token = await login('ada');
    const alerts = await call('/api/alerts', {}, token);
    const a = alerts.body.find((x: any) => x.state === 'NEW');
    const res = await call(`/api/alerts/${a.id}/acknowledge`, post({ comment: 'On it', ownerId: 'ada' }), token);
    assert.equal(res.status, 200);
    assert.equal((await call('/api/notifications', {}, token)).status, 200);
  });

  test('TC-75 automation routes need the service key and only return unsent messages', async () => {
    assert.equal((await call('/api/automation/notifications')).status, 401);
    const key = { headers: { 'x-service-key': 'svc-key' } };
    const res = await call('/api/automation/notifications', key);
    assert.equal(res.status, 200);
    assert.ok(res.body.length > 0 && res.body.every((n: { sentAt: unknown }) => n.sentAt === null));
    assert.equal((await call(`/api/automation/notifications/${res.body[0].id}/sent`, { method: 'POST', ...key })).status, 200);
    assert.ok(!(await call('/api/automation/notifications', key)).body.some((n: { id: string }) => n.id === res.body[0].id));
  });

  test('TC-76 simulation controls and forced requery answers are off unless enabled', async () => {
    const token = await login('ngozi');
    assert.equal((await call('/api/simulate/incident', post({}), token)).status, 404);
    assert.equal((await call('/api/simulator', post({ enabled: false }), token)).status, 404);
    assert.equal((await call('/api/transactions/TXN-1001/requery', post({ scenario: 'FAILED' }), token)).status, 404);
    assert.equal((await call('/api/simulator', {}, token)).body.available, false);
    assert.equal((await call('/api/transactions/TXN-1008/requery', post({}), await login('ada'))).status, 200);
  });
});
