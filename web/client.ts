// One interface, two transports: the in-browser demo and the REST API.
import { buildSeed } from '../shared/seed.ts';
import { OpsService, type ReversalDecision, type TxnFilter } from '../shared/service.ts';
import { MemoryStore } from '../shared/store.ts';
import type {
  Alert, AuditEntry, Notification, ProviderOutcome, Resolution, SimSettings, User, ValueStatus,
} from '../shared/types.ts';

type Msg = { message: string };
export type SimulatorView = SimSettings & { available: boolean };

export interface Client {
  live: boolean;
  signIn(user: User, password: string): Promise<void>;
  metrics(): ReturnType<OpsService['metrics']>;
  transactions(f: TxnFilter): ReturnType<OpsService['listTransactions']>;
  investigate(key: string): ReturnType<OpsService['investigate']>;
  requery(key: string, scenario?: ProviderOutcome): Promise<Msg>;
  evidence(key: string, valueStatus: ValueStatus, note: string, deliveredKobo?: number): Promise<Msg>;
  requestReversal(key: string, reason: string): Promise<Msg>;
  decideReversal(id: string, decision: ReversalDecision, note: string, override: boolean): Promise<Msg>;
  respond(id: string, note: string): Promise<Msg>;
  reconciliation(): ReturnType<OpsService['reconciliation']>;
  exception(key: string): ReturnType<OpsService['exceptionDetail']>;
  propose(id: string, resolution: Resolution, note: string): Promise<Msg>;
  decide(id: string, approve: boolean, note: string): Promise<Msg>;
  apiHealth(): ReturnType<OpsService['apiHealth']>;
  alerts(includeResolved: boolean): Promise<Alert[]>;
  notifications(): Promise<Notification[]>;
  acknowledge(id: string, comment: string, ownerId: string): Promise<Msg>;
  assign(id: string, ownerId: string): Promise<Msg>;
  audit(entityId?: string): Promise<AuditEntry[]>;
  simulator(): Promise<SimulatorView>;
  updateSimulator(patch: Partial<SimSettings>): Promise<Msg>;
  incident(): Promise<Msg>;
  stop(): void;
}

const requested = { message: 'Reversal sent for approval.' };

export function demoClient(): Client {
  const ops = new OpsService(new MemoryStore(buildSeed(Date.now())));
  const ready = ops.refresh();
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void ready.then(() => ops.tick()).finally(() => { busy = false; });
  }, 10_000);
  let user: User;
  const go = async <T>(fn: () => Promise<T>) => { await ready; return fn(); };
  return {
    live: false,
    signIn: async (u) => { user = u; },
    metrics: () => go(() => ops.metrics()),
    transactions: (f) => go(() => ops.listTransactions(f)),
    investigate: (key) => go(() => ops.investigate(key)),
    requery: (key, scenario) => go(() => ops.requery(user, key, scenario)),
    evidence: (key, value, note, delivered) => go(() => ops.recordEvidence(user, key, value, note, delivered)),
    requestReversal: (key, reason) => go(async () => { await ops.requestReversal(user, key, reason); return requested; }),
    decideReversal: (id, decision, note, override) => go(() => ops.decideReversal(user, id, decision, note, override)),
    respond: (id, note) => go(() => ops.respondToQuestion(user, id, note)),
    reconciliation: () => go(() => ops.reconciliation()),
    exception: (key) => go(() => ops.exceptionDetail(key)),
    propose: (id, r, note) => go(() => ops.proposeResolution(user, id, r, note)),
    decide: (id, approve, note) => go(() => ops.decideResolution(user, id, approve, note)),
    apiHealth: () => go(() => ops.apiHealth()),
    alerts: (all) => go(() => ops.listAlerts({ includeResolved: all })),
    notifications: () => go(() => ops.listNotifications()),
    acknowledge: (id, comment, ownerId) => go(() => ops.acknowledgeAlert(user, id, { comment, ownerId })),
    assign: (id, ownerId) => go(() => ops.assignAlert(user, id, ownerId)),
    audit: (entityId) => go(() => ops.listAudit(user, { entityId, limit: 200 })),
    simulator: () => go(async () => ({ ...(await ops.simulator()), available: true })),
    updateSimulator: (patch) => go(() => ops.updateSimulator(user, patch)),
    incident: () => go(() => ops.simulateIncident(user)),
    stop: () => clearInterval(timer),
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
  const query = (o: object) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]));
  return {
    live: true,
    signIn: async (user, password) => {
      token = '';
      token = (await call<{ token: string }>('/api/auth/login', { userId: user.id, password })).token;
    },
    metrics: () => call('/api/metrics'),
    transactions: (f) => call(`/api/transactions?${query(f)}`),
    investigate: (key) => call(`/api/transactions/${e(key)}`),
    requery: (key, scenario) => call(`/api/transactions/${e(key)}/requery`, { scenario }),
    evidence: (key, valueStatus, note, deliveredKobo) => call(`/api/transactions/${e(key)}/evidence`, { valueStatus, note, deliveredKobo }),
    requestReversal: async (key, reason) => { await call(`/api/transactions/${e(key)}/reversals`, { reason }); return requested; },
    decideReversal: (id, decision, note, override) => call(`/api/reversals/${e(id)}/decision`, { decision, note, override }),
    respond: (id, note) => call(`/api/reversals/${e(id)}/response`, { note }),
    reconciliation: () => call('/api/reconciliation'),
    exception: (key) => call(`/api/reconciliation/${e(key)}`),
    propose: (id, resolution, note) => call(`/api/exceptions/${e(id)}/proposal`, { resolution, note }),
    decide: (id, approve, note) => call(`/api/exceptions/${e(id)}/decision`, { approve, note }),
    apiHealth: () => call('/api/api-health'),
    alerts: (all) => call(`/api/alerts?includeResolved=${all}`),
    notifications: () => call('/api/notifications'),
    acknowledge: (id, comment, ownerId) => call(`/api/alerts/${e(id)}/acknowledge`, { comment, ownerId }),
    assign: (id, ownerId) => call(`/api/alerts/${e(id)}/assign`, { ownerId }),
    audit: (entityId) => call(`/api/audit?${query({ entityId, limit: 200 })}`),
    simulator: () => call('/api/simulator'),
    updateSimulator: (patch) => call('/api/simulator', patch),
    incident: () => call('/api/simulate/incident', {}),
    stop: () => {},
  };
}
