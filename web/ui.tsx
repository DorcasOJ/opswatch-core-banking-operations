import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { can, type Permission } from '../shared/rules.ts';
import type { User } from '../shared/types.ts';
import type { Client } from './client.ts';

export interface AppState {
  client: Client;
  user: User;
  /** Changes after every action, and on a timer, so views reload. */
  version: number;
  run(action: () => Promise<unknown>): Promise<boolean>;
  openReference(reference: string): void;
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
  const t = s.replaceAll('_', ' ').toLowerCase().replace(/\b(nip|atm|api)\b/g, (m) => m.toUpperCase());
  return t.charAt(0).toUpperCase() + t.slice(1);
};
export function duration(minutes: number) {
  const m = Math.max(0, Math.round(minutes));
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`;
}
export const ago = (iso: string) => `${duration((Date.now() - Date.parse(iso)) / 60_000)} ago`;

type Tone = 'good' | 'warn' | 'bad' | 'quiet';
const TONES: Record<string, Tone> = {
  SUCCESSFUL: 'good', HEALTHY: 'good', COMPLETED: 'good', RESOLVED: 'good',
  PENDING: 'warn', DEGRADED: 'warn', WARNING: 'warn', AWAITING_APPROVAL: 'warn', ESCALATED: 'warn', ACKNOWLEDGED: 'quiet',
  FAILED: 'bad', DOWN: 'bad', CRITICAL: 'bad', REQUIRED: 'bad', OPEN: 'bad',
};
const ICONS: Record<Tone, string> = { good: '✓', warn: '◷', bad: '!', quiet: '–' };
export function Pill({ value, label }: { value: string; label?: string }) {
  const tone = TONES[value] ?? 'quiet';
  return <span className={`pill ${tone}`}><i aria-hidden="true">{ICONS[tone]}</i>{label ?? words(value)}</span>;
}

export function Tile({ label, value, note, tone }: { label: string; value: ReactNode; note?: string; tone?: 'bad' }) {
  return (
    <div className={`tile${tone ? ` ${tone}` : ''}`}>
      <span className="label">{label}</span>
      <strong>{value}</strong>
      {note && <span className="muted">{note}</span>}
    </div>
  );
}

export function Button({ permission, onClick, children, kind }: { permission: Permission; onClick: () => void; children: ReactNode; kind?: 'primary' }) {
  const { user } = useApp();
  const allowed = can(user.role, permission);
  return (
    <button type="button" className={kind} disabled={!allowed} onClick={onClick} title={allowed ? undefined : `Not available to ${words(user.role)}`}>
      {children}
    </button>
  );
}

/** Approve or reject a colleague's request. */
export function Decision({ id, requestedBy, permission, decide }: {
  id: string; requestedBy: string | null; permission: Permission; decide: (approve: boolean, note: string) => Promise<unknown>;
}) {
  const { user, run } = useApp();
  const [note, setNote] = useState('');
  const own = requestedBy === user.id;
  const allowed = can(user.role, permission) && !own;
  return (
    <div className="form">
      <label htmlFor={`note-${id}`}>Decision note (required to reject)</label>
      <input id={`note-${id}`} value={note} onChange={(e) => setNote(e.target.value)} disabled={!allowed} />
      <div className="row">
        <button type="button" className="primary" disabled={!allowed} onClick={() => run(() => decide(true, note))}>Approve</button>
        <button type="button" disabled={!allowed} onClick={() => run(() => decide(false, note))}>Reject</button>
      </div>
      {!allowed && <p className="muted">{own ? 'You made this request, so another supervisor must decide it.' : 'Switch to the supervisor role to decide.'}</p>}
    </div>
  );
}
