import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { can, type NextAction, type Permission, type ReversalNeed } from '../shared/rules.ts';
import { CHANNELS } from '../shared/catalog.ts';
import { findUser } from '../shared/users.ts';
import type { DebitStatus, TxnType, User } from '../shared/types.ts';
import type { Client } from './client.ts';

export interface AppState {
  client: Client;
  user: User;
  /** Changes after every action, and on a timer, so views reload. */
  version: number;
  run(action: () => Promise<unknown>): Promise<boolean>;
  /** Opens the transaction list filtered to one payment type. */
  showType(type: TxnType): void;
  showActions(): void;
}
export const App = createContext<AppState>(null as unknown as AppState);
export const useApp = () => useContext(App);

export function useLoad<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const { version, user } = useApp();
  const [state, setState] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    let current = true;
    load().then(
      (data) => current && setState({ data }),
      (e: Error) => current && setState({ error: e.message }),
    );
    return () => { current = false; };
  }, [version, user.id, ...deps]);
  return state;
}

export function Loaded<T>({ state, children }: { state: { data?: T; error?: string }; children: (data: T) => ReactNode }) {
  if (state.error) return <p className="notice" role="alert">{state.error}</p>;
  if (state.data === undefined) return <p className="muted">Loading…</p>;
  return <>{children(state.data)}</>;
}

export const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;
const lagos = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const when = (iso: string) => lagos.format(new Date(iso));
export const words = (s: string) => {
  const t = s.replaceAll('_', ' ').toLowerCase().replace(/\b(nip|atm|api|pos|ussd)\b/g, (m) => m.toUpperCase());
  return t.charAt(0).toUpperCase() + t.slice(1);
};
/** "terminalId" to "Terminal ID". */
export const fieldName = (key: string) => {
  const t = key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/\b(id|atm|rrn|ussd)\b/g, (m) => m.toUpperCase());
  return t.charAt(0).toUpperCase() + t.slice(1);
};
export const channel = (type: TxnType) => CHANNELS[type].label;
export const who = (id: string | null) => (id ? findUser(id)?.name ?? words(id) : '—');
export function duration(minutes: number) {
  const m = Math.max(0, Math.round(minutes));
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`;
}
export const ago = (iso: string) => `${duration((Date.now() - Date.parse(iso)) / 60_000)} ago`;

type Tone = 'good' | 'warn' | 'bad' | 'quiet';
const TONES: Record<string, Tone> = {
  SUCCESSFUL: 'good', HEALTHY: 'good', COMPLETED: 'good', RESOLVED: 'good', PASS: 'good', ELIGIBLE: 'good', RECEIVED: 'good',
  PENDING: 'warn', DEGRADED: 'warn', WARNING: 'warn', AWAITING_APPROVAL: 'warn', ESCALATED: 'warn', WARN: 'warn',
  CONDITIONAL: 'warn', INFO_REQUESTED: 'warn', TIMEOUT: 'warn', PARTIAL: 'warn',
  FAILED: 'bad', DOWN: 'bad', CRITICAL: 'bad', NEW: 'bad', OPEN: 'bad', FAIL: 'bad', BLOCKED: 'bad', REJECTED: 'bad', NOT_FOUND: 'bad', NOT_RECEIVED: 'bad',
};
const ICONS: Record<Tone, string> = { good: '✓', warn: '◷', bad: '!', quiet: '–' };
export function Pill({ value, label, tone }: { value: string; label?: string; tone?: Tone }) {
  const shade = tone ?? TONES[value] ?? 'quiet';
  return <span className={`pill ${shade}`}><i aria-hidden="true">{ICONS[shade]}</i>{label ?? words(value)}</span>;
}

export const DEBIT: Record<DebitStatus, string> = { DEBITED: 'Yes', NOT_DEBITED: 'No', UNKNOWN: 'Unknown' };
export const NEED: Record<ReversalNeed, { label: string; tone: Tone }> = {
  NOT_APPLICABLE: { label: 'Not applicable', tone: 'quiet' },
  NOT_REQUIRED: { label: 'Not required', tone: 'quiet' },
  UNDETERMINED: { label: 'Undetermined', tone: 'warn' },
  REQUIRED: { label: 'Required', tone: 'bad' },
  UNVERIFIED: { label: 'Needs evidence', tone: 'warn' },
  ON_HOLD: { label: 'On hold', tone: 'warn' },
  IN_PROGRESS: { label: 'Pending approval', tone: 'warn' },
  COMPLETED: { label: 'Completed', tone: 'good' },
};
export const ACTION: Record<NextAction, string> = {
  NONE: 'No action', REQUERY: 'Requery', REQUEST_REVERSAL: 'Initiate reversal', GATHER_EVIDENCE: 'Gather evidence',
  AWAIT_APPROVAL: 'Await approval', ANSWER_QUESTION: 'Answer question', REVIEW_EXCEPTION: 'Review exception',
};

export function Tile({ label, value, note, tone, onClick }: { label: string; value: ReactNode; note?: string; tone?: 'bad'; onClick?: () => void }) {
  const body = (
    <>
      <span className="label">{label}</span>
      <strong>{value}</strong>
      {note && <span className="muted">{note}</span>}
    </>
  );
  const className = `tile${tone ? ` ${tone}` : ''}`;
  return onClick ? <button type="button" className={className} onClick={onClick}>{body}</button> : <div className={className}>{body}</div>;
}

export function Button({ permission, onClick, children, kind, disabled }: { permission: Permission; onClick: () => void; children: ReactNode; kind?: 'primary'; disabled?: boolean }) {
  const { user } = useApp();
  const allowed = can(user.role, permission);
  return (
    <button type="button" className={kind} disabled={!allowed || disabled} onClick={onClick} title={allowed ? undefined : `Not available to ${words(user.role)}`}>
      {children}
    </button>
  );
}

/** A labelled text input with a button, for actions that need a written reason. */
export function NoteAction({ id, label, placeholder, action, permission, submit }: {
  id: string; label: string; placeholder?: string; action: string; permission: Permission; submit: (note: string) => Promise<unknown>;
}) {
  const { run } = useApp();
  const [note, setNote] = useState('');
  return (
    <div className="form">
      <label htmlFor={id}>{label}</label>
      <input id={id} value={note} maxLength={500} placeholder={placeholder} onChange={(e) => setNote(e.target.value)} />
      <Button permission={permission} kind="primary" onClick={() => void run(() => submit(note)).then((ok) => ok && setNote(''))}>{action}</Button>
    </div>
  );
}
