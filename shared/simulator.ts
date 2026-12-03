// Scenario-based transaction generator. Used for the starting data and the live simulation.
// It only builds rows; OpsService decides when to save them.
import { CHANNELS, CHANNEL_TYPES, type Failure } from './catalog.ts';
import { MINUTE } from './rules.ts';
import type {
  ApiCall, ProviderOutcome, ProviderRecord, ScenarioKey, SimScript, SimSettings, Transaction, TxnEvent,
  TxnType, ValueStatus,
} from './types.ts';

export type Random = () => number;

export function seededRandom(seed: number): Random {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Scenario {
  label: string;
  does: string;
  rates: Pick<SimSettings, 'successPct' | 'failedPct' | 'pendingPct' | 'timeoutPct' | 'autoReversalPct'>;
  /** What the targeted service's health looks like while the scenario runs. */
  health: { errorPct: number; p95Ms: number; up: boolean } | null;
}

const rates = (successPct: number, failedPct: number, pendingPct: number, timeoutPct: number, autoReversalPct: number) =>
  ({ successPct, failedPct, pendingPct, timeoutPct, autoReversalPct });

export const SCENARIOS: Record<ScenarioKey, Scenario> = {
  NORMAL: { label: 'Normal operations', does: 'Mostly successful traffic. Most clear-cut failures reverse by themselves.', rates: rates(85, 7, 5, 3, 80), health: null },
  PROVIDER_DEGRADATION: { label: 'Provider degradation', does: 'The chosen service slows down and more of its payments fail or hang.', rates: rates(60, 15, 10, 15, 60), health: { errorPct: 9, p95Ms: 3600, up: true } },
  FAILURE_SPIKE: { label: 'Payment failure spike', does: 'A large share of payments through the chosen service fail.', rates: rates(50, 40, 5, 5, 50), health: { errorPct: 22, p95Ms: 1800, up: true } },
  TIMEOUT_INCIDENT: { label: 'Timeout incident', does: 'The chosen service stops answering in time.', rates: rates(40, 10, 10, 40, 40), health: { errorPct: 45, p95Ms: 9500, up: false } },
  RECON_DISCREPANCY: { label: 'Reconciliation discrepancy', does: 'Provider and settlement reports disagree with our records more often.', rates: rates(85, 7, 5, 3, 60), health: null },
  DUPLICATES: { label: 'Duplicate transactions', does: 'The provider reports some references twice.', rates: rates(85, 7, 5, 3, 60), health: null },
  DELAYED_REVERSAL: { label: 'Delayed reversals', does: 'Failures rise and automatic reversal stops working.', rates: rates(70, 25, 3, 2, 0), health: null },
};

export const defaultSettings = (now: number): SimSettings => ({
  id: 'sim', enabled: true, scenario: 'NORMAL', incidentService: 'switch-gateway', perMinute: 3,
  minNaira: 500, maxNaira: 200_000, channels: [...CHANNEL_TYPES], ...SCENARIOS.NORMAL.rates,
  lastTickAt: new Date(now).toISOString(),
});

export interface Generated {
  transaction: Transaction;
  events: TxnEvent[];
  apiCall: ApiCall;
  providerRecords: ProviderRecord[];
  script: SimScript;
}

interface Options {
  settings: SimSettings;
  random: Random;
  /** Unique, used to build ids and the reference. */
  key: string;
  reference: string;
  at: number;
  /** True for older payments whose settlement line has already arrived. */
  settled?: boolean;
}

const pick = <T>(list: T[], random: Random): T => list[Math.floor(random() * list.length)]!;
const digits = (n: number, random: Random) => Array.from({ length: n }, () => Math.floor(random() * 10)).join('');
const PLACES = ['Ikeja', 'Yaba', 'Lekki', 'Surulere', 'Marina'];

export function channelDetails(type: TxnType, random: Random): Record<string, string> {
  switch (type) {
    case 'NIP_TRANSFER':
      return { sessionId: `NIP${digits(12, random)}`, beneficiaryBank: pick(['Demo Bank B', 'Demo Bank C', 'Demo Bank D'], random) };
    case 'POS_PURCHASE':
      return { terminalId: `T${digits(7, random)}`, merchantId: `M${digits(9, random)}`, acquirer: 'Demo Acquirer', cardScheme: 'Scheme A', authCode: digits(6, random), rrn: digits(12, random) };
    case 'ATM_ON_US':
    case 'ATM_NOT_ON_US':
      return { atmId: `ATM${digits(5, random)}`, location: `${pick(PLACES, random)} branch`, acquirer: type === 'ATM_ON_US' ? 'Our bank' : 'Demo Bank C', card: `**** ${digits(4, random)}`, rrn: digits(12, random) };
    case 'CARD_ONLINE':
      return { merchant: pick(['ShopDemo', 'TravelDemo', 'StreamDemo'], random), cardScheme: 'Scheme A', authCode: digits(6, random), rrn: digits(12, random) };
    case 'USSD_TRANSFER':
      return { ussdSessionId: `USSD${digits(10, random)}`, network: pick(['Network A', 'Network B'], random), beneficiaryBank: 'Demo Bank B' };
    case 'BILL_PAYMENT':
      return { biller: pick(['PowerCo Demo', 'CableCo Demo', 'WaterCo Demo'], random), customerReference: digits(11, random) };
    case 'AIRTIME':
      return { network: pick(['Network A', 'Network B'], random), phone: `080****${digits(4, random)}` };
  }
}

export const RESPONSE: Record<ProviderOutcome, { code: string | null; message: string }> = {
  SUCCESSFUL: { code: '00', message: 'Approved or completed successfully' },
  FAILED: { code: '91', message: 'Beneficiary bank or switch unavailable' },
  PENDING: { code: '09', message: 'Request is still being processed' },
  NOT_FOUND: { code: '25', message: 'No record of this reference' },
  TIMEOUT: { code: null, message: 'No response from provider' },
};

export function generate({ settings, random, key, reference, at, settled }: Options): Generated {
  const targeted = settings.scenario !== 'NORMAL' && SCENARIOS[settings.scenario].health !== null;
  const type = pick(settings.channels, random);
  const channel = CHANNELS[type];
  // Incident rates apply only to payments that pass through the troubled service.
  const mix = targeted && !channel.path.includes(settings.incidentService) ? SCENARIOS.NORMAL.rates : settings;
  const roll = random() * 100;
  const kind = roll < mix.successPct ? 'SUCCESS'
    : roll < mix.successPct + mix.failedPct ? 'FAILED'
    : roll < mix.successPct + mix.failedPct + mix.pendingPct ? 'PENDING' : 'TIMEOUT';

  const step = 500;
  const span = Math.max(0, Math.floor((settings.maxNaira - settings.minNaira) / step));
  const amountKobo = (settings.minNaira + Math.floor(random() * (span + 1)) * step) * 100;
  const iso = (ms: number) => new Date(ms).toISOString();
  const createdAt = iso(at);
  const done = iso(at + 3000);

  let status: Transaction['status'] = 'SUCCESSFUL';
  let debit: Transaction['debitStatus'] = 'DEBITED';
  let value: ValueStatus = 'RECEIVED';
  let failure: Failure | null = null;
  let deliveredKobo: number | null = null;
  if (kind === 'FAILED') {
    failure = pick(channel.failures, random);
    status = 'FAILED';
    debit = failure.debit;
    value = failure.value;
    if (value === 'PARTIAL') deliveredKobo = Math.floor(amountKobo * 0.4 / 100_000) * 100_000;
  } else if (kind !== 'SUCCESS') {
    status = 'PENDING';
    value = 'UNKNOWN';
    debit = random() < 0.8 ? 'DEBITED' : 'UNKNOWN';
  }
  const timeout = kind === 'TIMEOUT';
  const reason = failure?.reason ?? (timeout ? 'Timed out waiting for a response' : kind === 'PENDING' ? 'Awaiting provider confirmation' : null);
  const code = failure?.code ?? (timeout ? '68' : kind === 'PENDING' ? '09' : null);

  const id = `txn-${key}`;
  const transaction: Transaction = {
    id, reference, accountRef: `ACC-****${digits(4, random)}`, amountKobo, type, status,
    debitStatus: debit, valueStatus: value, deliveredKobo, valueRecordedBy: null, valueNote: null,
    reversalStatus: status === 'FAILED' && debit === 'DEBITED' ? 'REQUIRED' : 'NOT_REQUIRED',
    provider: channel.provider, failureCode: code, failureReason: reason, details: channelDetails(type, random),
    createdAt, updatedAt: done,
  };

  const events: TxnEvent[] = [{ id: `ev-${key}-1`, transactionId: id, at: createdAt, kind: 'STATUS', fromStatus: null, toStatus: 'PENDING', message: `${channel.label} received`, actor: 'system' }];
  if (debit === 'DEBITED') events.push({ id: `ev-${key}-2`, transactionId: id, at: iso(at + 1000), kind: 'NOTE', fromStatus: null, toStatus: null, message: 'Customer account debited', actor: 'system' });
  events.push({
    id: `ev-${key}-3`, transactionId: id, at: done, kind: status === 'SUCCESSFUL' ? 'STATUS' : 'ERROR',
    fromStatus: status === 'PENDING' ? null : 'PENDING', toStatus: status === 'PENDING' ? null : status,
    message: reason ?? 'Provider approved the transaction', actor: 'system',
  });

  const systemError = failure?.code === '96';
  const apiCall: ApiCall = {
    id: `api-${key}`, transactionId: id, service: channel.provider, method: 'POST', endpoint: '/v1/payments',
    httpStatus: timeout ? 504 : systemError ? 502 : 200, responseCode: code ?? '00',
    latencyMs: timeout ? 30_000 : 180 + Math.floor(random() * 700), at: done,
    responseBody: timeout ? { status: 'TIMEOUT' } : { status, code: code ?? '00', message: reason ?? 'Approved' },
    error: timeout ? 'Gateway timeout' : systemError ? 'Bad gateway' : null,
  };

  const records: ProviderRecord[] = [];
  const reachedProvider = !(status === 'FAILED' && debit === 'NOT_DEBITED');
  if (reachedProvider) {
    records.push({
      id: `prv-${key}`, reference, provider: channel.provider, providerRef: `PRV-${digits(8, random)}`, status,
      amountKobo, settledKobo: status === 'SUCCESSFUL' && settled ? amountKobo : null, receivedAt: done,
    });
    const main = records[0]!;
    if (settings.scenario === 'RECON_DISCREPANCY' && random() < 0.25) {
      const how = Math.floor(random() * 4);
      if (how === 0) main.status = status === 'SUCCESSFUL' ? 'FAILED' : 'SUCCESSFUL';
      else if (how === 1) main.amountKobo = amountKobo - 50_000 > 0 ? amountKobo - 50_000 : amountKobo + 50_000;
      else if (how === 2) records.length = 0;
      else main.settledKobo = status === 'SUCCESSFUL' ? Math.max(amountKobo - 10_000, 0) : amountKobo;
    }
    if (settings.scenario === 'DUPLICATES' && random() < 0.2) {
      records.push({ ...main, id: `prv-${key}-b`, providerRef: `PRV-${digits(8, random)}` });
    }
  }

  const outcomeRoll = random();
  const outcome: ProviderOutcome = status !== 'PENDING' ? status : outcomeRoll < 0.55 ? 'SUCCESSFUL' : outcomeRoll < 0.9 ? 'FAILED' : 'PENDING';
  const script: SimScript = {
    id: reference, outcome,
    valueStatus: status !== 'PENDING' ? value : outcome === 'SUCCESSFUL' ? 'RECEIVED' : outcome === 'FAILED' ? 'NOT_RECEIVED' : 'UNKNOWN',
    debitStatus: debit === 'UNKNOWN' ? (outcome === 'FAILED' && random() < 0.3 ? 'NOT_DEBITED' : 'DEBITED') : debit,
    autoAfter: null,
  };
  // The simulated core system later settles some payments itself.
  const settlesItself = status === 'PENDING' ? outcome !== 'PENDING' && random() < 0.8
    : status === 'FAILED' && random() * 100 < settings.autoReversalPct;
  if (settlesItself) script.autoAfter = iso(at + (1 + random() * 5) * MINUTE);

  return { transaction, events, apiCall, providerRecords: records, script };
}
