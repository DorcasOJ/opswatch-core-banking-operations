import { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { can } from '../shared/rules.ts';
import { USERS, findUser } from '../shared/users.ts';
import { demoClient, httpClient, type Client } from './client.ts';
import { App } from './ui.tsx';
import { Alerts, Audit, Health, Investigation, Overview, Reconciliation, Transactions, type Filter } from './views.tsx';

const live = Boolean((window as { OPS_API?: boolean }).OPS_API);
const NAV = [
  ['overview', 'Overview'], ['transactions', 'Transactions'], ['reconciliation', 'Reconciliation'],
  ['health', 'API health'], ['alerts', 'Alerts'], ['audit', 'Audit log'],
] as const;
const NO_FILTER: Filter = { search: '', status: '', type: '', page: 0 };

function Root() {
  const [client, setClient] = useState<Client>(() => (live ? httpClient() : demoClient()));
  const [user, setUser] = useState(USERS[0]!);
  const [signedIn, setSignedIn] = useState(false);
  const [password, setPassword] = useState('');
  const [route, setRoute] = useState(() => location.hash.slice(1) || 'overview');
  const [filter, setFilter] = useState(NO_FILTER);
  const [version, setVersion] = useState(0);
  const [toast, setToast] = useState<{ text: string; bad?: boolean } | null>(null);
  const [alertCount, setAlertCount] = useState(0);

  useEffect(() => {
    const onHash = () => { setRoute(location.hash.slice(1) || 'overview'); window.scrollTo(0, 0); };
    addEventListener('hashchange', onHash);
    const timer = setInterval(() => setVersion((v) => v + 1), 20_000);
    return () => { removeEventListener('hashchange', onHash); clearInterval(timer); };
  }, []);

  useEffect(() => { if (!client.live) void client.signIn(user, '').then(() => setSignedIn(true)); }, [client]);
  useEffect(() => { if (signedIn) client.alerts(false).then((a) => setAlertCount(a.filter((x) => x.state === 'OPEN').length), () => {}); }, [client, signedIn, version]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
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

  const openReference = useCallback((reference: string) => {
    void client.transactions({ search: reference, limit: 100 }).then(({ items }) => {
      const found = items.find((t) => t.reference === reference);
      if (found) location.hash = `t-${found.id}`;
      else location.hash = 'reconciliation';
    });
  }, [client]);

  const state = useMemo(() => ({ client, user, version, run, openReference }), [client, user, version, run, openReference]);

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

  const section = route.startsWith('t-') ? 'transactions' : route;
  const title = route.startsWith('t-') ? 'Transaction investigation' : NAV.find(([k]) => k === route)?.[1] ?? 'Overview';

  const picker = (
    <label className="who">Acting as
      <select id="role" value={user.id} onChange={(e) => (signedIn ? void switchUser(e.target.value) : setUser(findUser(e.target.value)!))}>
        {USERS.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
      </select>
    </label>
  );
  const message = toast && <div className={`toast${toast.bad ? ' bad' : ''}`} role="status">{toast.text}</div>;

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
              <li key={key}><a href={`#${key}`} aria-current={section === key ? 'page' : undefined}>{label}{key === 'alerts' && alertCount > 0 && <b>{alertCount}</b>}</a></li>
            ))}
          </ul>
          <p className="synthetic">Prototype. All data is synthetic.</p>
        </nav>
        <main>
          <header>
            <h1>{title}</h1>
            <div className="row">
              {picker}
              <button type="button" disabled={!can(user.role, 'simulate')} onClick={() => void run(() => client.simulate())}>Simulate outage</button>
              {!live && <button type="button" onClick={() => { setSignedIn(false); setUser(USERS[0]!); setFilter(NO_FILTER); location.hash = 'overview'; setClient(demoClient()); setVersion((v) => v + 1); }}>Reset demo</button>}
            </div>
          </header>
          {route.startsWith('t-') ? <Investigation key={route} id={route.slice(2)} />
            : route === 'transactions' ? <Transactions filter={filter} setFilter={setFilter} />
            : route === 'reconciliation' ? <Reconciliation />
            : route === 'health' ? <Health />
            : route === 'alerts' ? <Alerts />
            : route === 'audit' ? <Audit />
            : <Overview />}
        </main>
        {message}
      </div>
    </App.Provider>
  );
}

createRoot(document.getElementById('root')!).render(<Root />);
