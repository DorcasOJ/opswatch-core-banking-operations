// One interface, two transports: the in-browser demo and the REST API.
import { buildSeed } from '../shared/seed.ts';
import { OpsService, type TxnFilter } from '../shared/service.ts';
import { MemoryStore } from '../shared/store.ts';
import type { Alert, AuditEntry, Resolution, User } from '../shared/types.ts';

type Msg = { message: string };

export interface Client {
  live: boolean;
  signIn(user: User, password: string): Promise<void>;
  metrics(): ReturnType<OpsService['metrics']>;
  transactions(f: TxnFilter): ReturnType<OpsService['listTransactions']>;
  investigate(id: string): ReturnType<OpsService['investigate']>;
  requery(id: string): Promise<Msg>;
  requestReversal(id: string, reason: string): Promise<unknown>;
  decideReversal(id: string, approve: boolean, note: string): Promise<Msg>;
  reconciliation(): ReturnType<OpsService['reconciliation']>;
  propose(id: string, resolution: Resolution, note: string): Promise<Msg>;
  decide(id: string, approve: boolean, note: string): Promise<Msg>;
  apiHealth(): ReturnType<OpsService['apiHealth']>;
  alerts(includeResolved: boolean): Promise<Alert[]>;
  acknowledge(id: string): Promise<Msg>;
  audit(): Promise<AuditEntry[]>;
  simulate(): Promise<Msg>;
}

export function demoClient(): Client {
  const ops = new OpsService(new MemoryStore(buildSeed(Date.now())));
  const ready = ops.refresh();
  setInterval(() => void ops.heartbeat(), 60_000);
  let user: User;
  const go = async <T>(fn: () => Promise<T>) => { await ready; return fn(); };
  return {
    live: false,
    signIn: async (u) => { user = u; },
    metrics: () => go(() => ops.metrics()),
    transactions: (f) => go(() => ops.listTransactions(f)),
    investigate: (id) => go(() => ops.investigate(id)),
    requery: (id) => go(() => ops.requery(user, id)),
    requestReversal: (id, reason) => go(async () => { await ops.requestReversal(user, id, reason); return { message: 'Reversal sent for approval.' }; }),
    decideReversal: (id, approve, note) => go(() => ops.decideReversal(user, id, approve, note)),
    reconciliation: () => go(() => ops.reconciliation()),
    propose: (id, r, note) => go(() => ops.proposeResolution(user, id, r, note)),
    decide: (id, approve, note) => go(() => ops.decideResolution(user, id, approve, note)),
    apiHealth: () => go(() => ops.apiHealth()),
    alerts: (all) => go(() => ops.listAlerts({ includeResolved: all })),
    acknowledge: (id) => go(() => ops.acknowledgeAlert(user, id)),
    audit: () => go(() => ops.listAudit(user, { limit: 200 })),
    simulate: () => go(() => ops.simulateIncident(user)),
  };
}

export function httpClient(): Client {
  let token = '';
  async function call<T>(path: string, body?: object): Promise<T> {
    const res = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message ?? 'Request failed.');
    return data as T;
  }
  const e = encodeURIComponent;
  return {
    live: true,
    signIn: async (user, password) => {
      token = '';
      token = (await call<{ token: string }>('/api/auth/login', { userId: user.id, password })).token;
    },
    metrics: () => call('/api/metrics'),
    transactions: (f) => call(`/api/transactions?${new URLSearchParams(Object.entries(f).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]))}`),
    investigate: (id) => call(`/api/transactions/${e(id)}`),
    requery: (id) => call(`/api/transactions/${e(id)}/requery`, {}),
    requestReversal: async (id, reason) => { await call(`/api/transactions/${e(id)}/reversals`, { reason }); return { message: 'Reversal sent for approval.' }; },
    decideReversal: (id, approve, note) => call(`/api/reversals/${e(id)}/decision`, { approve, note }),
    reconciliation: () => call('/api/reconciliation'),
    propose: (id, resolution, note) => call(`/api/exceptions/${e(id)}/proposal`, { resolution, note }),
    decide: (id, approve, note) => call(`/api/exceptions/${e(id)}/decision`, { approve, note }),
    apiHealth: () => call('/api/api-health'),
    alerts: (all) => call(`/api/alerts?includeResolved=${all}`),
    acknowledge: (id) => call(`/api/alerts/${e(id)}/acknowledge`, {}),
    audit: () => call('/api/audit?limit=200'),
    simulate: () => call('/api/simulate/incident', {}),
  };
}
