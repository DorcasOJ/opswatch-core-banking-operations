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
    assert.equal(list.body.total, 2);
    assert.equal((await call('/api/transactions/txn-1001', {}, token)).body.transaction.reference, 'TXN-1001');
    assert.equal((await call('/api/transactions/none', {}, token)).status, 404);
  });

  test('TC-31 enforces roles and validates bodies', async () => {
    const analyst = await login('ada');
    const supervisor = await login('tunde');
    assert.equal((await call('/api/reversals/rev-1005/decision', post({ approve: true }), analyst)).status, 403);
    assert.equal((await call('/api/reversals/rev-1005/decision', post({ approve: 'yes' }), supervisor)).status, 400);
    assert.equal((await call('/api/reversals/rev-1005/decision', { method: 'POST', body: '{bad' }, supervisor)).status, 400);
    assert.equal((await call('/api/audit', {}, analyst)).status, 403);
    assert.equal((await call('/api/audit', {}, supervisor)).status, 200);
  });

  test('TC-32 automation routes need the service key', async () => {
    assert.equal((await call('/api/automation/alerts')).status, 401);
    const res = await call('/api/automation/alerts', { headers: { 'x-service-key': 'svc-key' } });
    assert.equal(res.status, 200);
    assert.ok(res.body.every((a: { severity: string }) => a.severity === 'CRITICAL'));
  });

  test('TC-33 simulation is off unless enabled', async () => {
    assert.equal((await call('/api/simulate/incident', post({}), await login('ngozi'))).status, 404);
  });
});
