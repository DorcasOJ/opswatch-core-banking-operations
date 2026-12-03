import { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SCENARIOS } from '../shared/simulator.ts';
import type { TxnType } from '../shared/types.ts';
import { USERS, findUser } from '../shared/users.ts';
import { Alerts } from './alerts.tsx';
import { demoClient, httpClient, type Client, type SimulatorView } from './client.ts';
import { Health } from './health.tsx';
import { ExceptionDetail, Reconciliation } from './reconciliation.tsx';
import { Simulator } from './simulator.tsx';
import { Investigation, Transactions, type Filter } from './transactions.tsx';
import { App } from './ui.tsx';
import { Audit, Overview } from './views.tsx';

const live = Boolean((window as { OPS_API?: boolean }).OPS_API);
const NAV = [
  ['overview', 'Overview'], ['transactions', 'Transactions'], ['reconciliation', 'Reconciliation'],
  ['health', 'API health'], ['alerts', 'Alerts'], ['audit', 'Audit log'], ['simulator', 'Simulator'],
] as const;
const TITLES: Record<string, string> = { transactions: 'Transaction investigation', reconciliation: 'Reconciliation exception', health: 'Service detail' };
const NO_FILTER: Filter = { search: '', status: '', type: '', action: '', page: 0 };
const readRoute = () => location.hash.slice(1) || 'overview';

function Root() {
  const [client, setClient] = useState<Client>(() => (live ? httpClient() : demoClient()));
  const [user, setUser] = useState(USERS[0]!);
  const [signedIn, setSignedIn] = useState(false);
  const [password, setPassword] = useState('');
  const [route, setRoute] = useState(readRoute);
  const [filter, setFilter] = useState(NO_FILTER);
  const [version, setVersion] = useState(0);
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const [alertCount, setAlertCount] = useState(0);
  const [sim, setSim] = useState<SimulatorView | null>(null);

  useEffect(() => {
    const onHash = () => { setRoute(readRoute()); window.scrollTo(0, 0); };
    addEventListener('hashchange', onHash);
    const timer = setInterval(() => setVersion((v) => v + 1), 10_000);
    return () => { removeEventListener('hashchange', onHash); clearInterval(timer); };
  }, []);

  useEffect(() => { if (!client.live) void client.signIn(user, '').then(() => setSignedIn(true)); }, [client]);
  useEffect(() => {
    if (!signedIn) return;
    client.alerts(false).then((a) => setAlertCount(a.filter((x) => x.state === 'NEW').length), () => {});
    client.simulator().then(setSim, () => {});
  }, [client, signedIn, version]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const run = useCallback(async (action: () => Promise<unknown>) => {
    try {
      const result = (await action()) as { message?: string } | undefined;
      setToast({ text: result?.message ?? 'Done.' });
      return true;
    } catch (e) {
      setToast({ text: (e as Error).message, bad: true });
      return false;
    } finally {
      setVersion((v) => v + 1);
    }
  }, []);

  const showList = useCallback((patch: Partial<Filter>) => {
    setFilter({ ...NO_FILTER, ...patch });
    location.hash = 'transactions';
  }, []);
  const showType = useCallback((type: TxnType) => showList({ type }), [showList]);
  const showActions = useCallback(() => showList({ action: 'ANY' }), [showList]);

  const state = useMemo(() => ({ client, user, version, run, showType, showActions }), [client, user, version, run, showType, showActions]);

  async function switchUser(id: string) {
    const next = findUser(id)!;
    try {
      await client.signIn(next, password);
      setUser(next);
      setSignedIn(true);
      setToast({ text: `Now acting as ${next.name}.` });
    } catch (e) {
      setToast({ text: (e as Error).message, bad: true });
    }
  }

  const slash = route.indexOf('/');
  const section = slash < 0 ? route : route.slice(0, slash);
  const item = slash < 0 ? '' : decodeURIComponent(route.slice(slash + 1));
  const title = (item && TITLES[section]) || NAV.find(([k]) => k === section)?.[1] || 'Overview';

  const picker = (
    <label className="who">Acting as
      <select id="role" value={user.id} onChange={(e) => (signedIn ? void switchUser(e.target.value) : setUser(findUser(e.target.value)!))}>
        {USERS.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
      </select>
    </label>
  );
  const message = toast && <div className={`toast${toast.bad ? ' bad' : ''}`} role="status">{toast.text}</div>;

  function reset() {
    client.stop();
    setSignedIn(false);
    setUser(USERS[0]!);
    setFilter(NO_FILTER);
    setSim(null);
    location.hash = 'overview';
    setClient(demoClient());
    setVersion((v) => v + 1);
  }

  if (!signedIn) {
    return live ? (
      <main className="signin">
        <h1>OpsWatch</h1>
        {picker}
        <label>Demo password<input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void switchUser(user.id)} /></label>
        <button type="button" className="primary" onClick={() => void switchUser(user.id)}>Sign in</button>
        {message}
      </main>
    ) : <p className="muted signin">Loading demo data…</p>;
  }

  return (
    <App.Provider value={state}>
      <div className="shell">
        <nav aria-label="Modules">
          <div className="brand">OpsWatch<span>Core banking operations</span></div>
          <ul>
            {NAV.map(([key, label]) => (
              <li key={key}><a href={`#${key}`} aria-current={section === key ? 'page' : undefined}>{label}{key === 'alerts' && alertCount > 0 && <b title="New alerts">{alertCount}</b>}</a></li>
            ))}
          </ul>
          <p className="synthetic">Prototype. All data is synthetic.</p>
        </nav>
        <main>
          <header>
            <h1>{title}</h1>
            <div className="row">
              {sim?.available && (
                <a className={`live${sim.enabled ? ' on' : ''}`} href="#simulator">
                  <i aria-hidden="true" />{sim.enabled ? `Simulating: ${SCENARIOS[sim.scenario].label}` : 'Simulation paused'}
                </a>
              )}
              {picker}
              {!live && <button type="button" onClick={reset}>Reset demo</button>}
            </div>
          </header>
          {section === 'transactions' ? (item ? <Investigation key={item} reference={item} /> : <Transactions filter={filter} setFilter={setFilter} />)
            : section === 'reconciliation' ? (item ? <ExceptionDetail key={item} reference={item} /> : <Reconciliation />)
            : section === 'health' ? <Health service={item || undefined} />
            : section === 'alerts' ? <Alerts />
            : section === 'audit' ? <Audit />
            : section === 'simulator' ? <Simulator />
            : <Overview />}
        </main>
        {message}
      </div>
    </App.Provider>
  );
}

createRoot(document.getElementById('root')!).render(<Root />);
