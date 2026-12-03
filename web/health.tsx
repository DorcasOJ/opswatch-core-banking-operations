import { THRESHOLDS } from '../shared/rules.ts';
import { LineChart } from './chart.tsx';
import type { Client } from './client.ts';
import { Loaded, Pill, ago, channel, naira, useApp, useLoad, when, words } from './ui.tsx';

type Data = Awaited<ReturnType<Client['apiHealth']>>;
type Service = Data['services'][number];

const limits = `State follows the latest check, and a service with no check in the last ${THRESHOLDS.healthWindowMin} minutes is unknown. Degraded means errors above ${THRESHOLDS.errorRatePct}% or p95 latency above ${THRESHOLDS.p95Ms.toLocaleString()} ms. Down means the latest check could not reach the service.`;

export function Health({ service }: { service?: string }) {
  const { client } = useApp();
  const state = useLoad(() => client.apiHealth());
  return (
    <Loaded state={state}>{(d) => {
      if (!service) return <All d={d} />;
      const found = d.services.find((s) => s.service === service);
      return found ? <One s={found} d={d} /> : <p className="notice">No service called {service}. <a href="#health">Back to API health</a></p>;
    }}</Loaded>
  );
}

function All({ d }: { d: Data }) {
  return (
    <>
      <p className="muted">{limits}</p>
      <section>
        <h2>Services</h2>
        <div className="scroll">
          <table>
            <thead><tr><th>Service</th><th>State</th><th className="num">Error rate</th><th className="num">p95</th><th className="num">Reachable, 24 h</th><th>Last successful check</th><th className="num">Affected payments</th><th>Alert</th></tr></thead>
            <tbody>
              {d.services.map((s) => (
                <tr key={s.service}>
                  <td><a className="mono" href={`#health/${s.service}`}>{s.service}</a><div className="muted">{s.info.does}</div></td>
                  <td><Pill value={s.state} /></td>
                  <td className="num mono">{s.errorRatePct}%</td>
                  <td className="num mono">{s.p95Ms.toLocaleString()} ms</td>
                  <td className="num mono">{s.availabilityPct}%</td>
                  <td className="nowrap">{s.lastSuccessAt ? ago(s.lastSuccessAt) : 'Never'}</td>
                  <td className="num mono">{s.affectedCount}</td>
                  <td>{s.alert ? <a href="#alerts">{words(s.alert.state)}</a> : <span className="muted">None</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section>
        <h2>Payment journeys</h2>
        <p className="muted">Each channel is only as healthy as the weakest service it passes through.</p>
        <ul className="journeys">
          {d.journeys.map((j) => (
            <li key={j.type}>
              <b>{channel(j.type)}</b>
              <span className="chain">
                {j.path.map((p, i) => (
                  <span key={p.service}>{i > 0 && <span aria-hidden="true">→</span>}<a href={`#health/${p.service}`}><Pill value={p.state} label={p.service} /></a></span>
                ))}
              </span>
              <Pill value={j.state} />
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

function One({ s, d }: { s: Service; d: Data }) {
  const channels = d.journeys.filter((j) => j.path.some((p) => p.service === s.service));
  return (
    <>
      <a href="#health">← API health</a>
      <div className="txnhead"><h2 className="mono">{s.service}</h2><Pill value={s.state} /></div>
      <dl className="panel">
        <div className="pair"><dt>What it does</dt><dd>{s.info.does}</dd></div>
        <div className="pair"><dt>What is monitored</dt><dd>{s.info.monitored}</dd></div>
        <div className="pair"><dt>If it fails</dt><dd>{s.info.ifItFails}</dd></div>
        <div className="pair"><dt>Channels that depend on it</dt><dd>{channels.length ? channels.map((c) => channel(c.type)).join(', ') : 'No payment channel'}</dd></div>
      </dl>
      <dl className="facts">
        <div><dt>Response time, p95</dt><dd>{s.p95Ms.toLocaleString()} ms</dd></div>
        <div><dt>Error rate</dt><dd>{s.errorRatePct}%</dd></div>
        <div><dt>Reachable, 24 h</dt><dd>{s.availabilityPct}%</dd></div>
        <div><dt>Failed requests, 24 h</dt><dd>{s.failed24h.toLocaleString()}</dd></div>
        <div><dt>Last check</dt><dd>{s.lastCheckAt ? ago(s.lastCheckAt) : 'Never'}</dd></div>
        <div><dt>Last successful check</dt><dd>{s.lastSuccessAt ? ago(s.lastSuccessAt) : 'Never'}</dd></div>
      </dl>
      <p className={`notice${s.alert?.severity === 'CRITICAL' ? ' bad' : ''}`}>
        {s.alert ? <>Alert triggered: {s.alert.message}. State: {words(s.alert.state).toLowerCase()}. <a href="#alerts">Open alerts</a></> : 'No alert is active for this service.'}
      </p>
      <div className="split">
        <section className="chartbox"><LineChart title="Error rate, hourly" unit="%" limit={THRESHOLDS.errorRatePct} points={s.series.map((x) => ({ at: x.at, value: x.errorRatePct }))} /></section>
        <section className="chartbox"><LineChart title="Worst p95 latency, hourly" unit=" ms" limit={THRESHOLDS.p95Ms} points={s.series.map((x) => ({ at: x.at, value: x.p95Ms }))} /></section>
      </div>
      <section>
        <h3>Incident history, last 24 hours</h3>
        <div className="scroll">
          <table>
            <thead><tr><th>Started (WAT)</th><th>Ended</th><th>Kind</th><th className="num">Worst error rate</th><th className="num">Worst p95</th><th className="num">Affected payments</th></tr></thead>
            <tbody>
              {s.incidents.map((i) => (
                <tr key={i.start}>
                  <td className="mono">{when(i.start)}</td>
                  <td className="mono">{i.end ? when(i.end) : <Pill value="WARN" label="Ongoing" />}</td>
                  <td>{i.down ? 'Unreachable' : 'Degraded'}</td>
                  <td className="num mono">{i.worstErrorPct}%</td><td className="num mono">{i.worstP95Ms.toLocaleString()} ms</td><td className="num mono">{i.affected}</td>
                </tr>
              ))}
              {!s.incidents.length && <tr><td colSpan={6} className="muted">No incidents in the last 24 hours.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      <section>
        <h3>Affected payments{s.affectedCount > s.affected.length ? ` (latest ${s.affected.length} of ${s.affectedCount})` : ''}</h3>
        <p className="muted">Unsuccessful payments that pass through this service and happened during an incident. Timing links them; it does not prove cause.</p>
        <div className="scroll">
          <table>
            <thead><tr><th>Reference</th><th>Channel</th><th className="num">Amount</th><th>Status</th><th>Time (WAT)</th></tr></thead>
            <tbody>
              {s.affected.map((t) => (
                <tr key={t.id}><td><a className="mono" href={`#transactions/${t.reference}`}>{t.reference}</a></td><td>{channel(t.type)}</td><td className="num mono">{naira(t.amountKobo)}</td><td><Pill value={t.status} /></td><td className="mono">{when(t.createdAt)}</td></tr>
              ))}
              {!s.affected.length && <tr><td colSpan={5} className="muted">None.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
      {s.failedRequests.length > 0 && (
        <section>
          <h3>Failed requests</h3>
          <div className="scroll">
            <table>
              <thead><tr><th>Time (WAT)</th><th>Request</th><th className="num">HTTP</th><th className="num">Latency</th><th>Error</th></tr></thead>
              <tbody>
                {s.failedRequests.map((c) => (
                  <tr key={c.id}><td className="mono">{when(c.at)}</td><td className="mono">{c.transactionId ? <a href={`#transactions/${c.transactionId}`}>{c.method} {c.endpoint}</a> : `${c.method} ${c.endpoint}`}</td><td className="num mono">{c.httpStatus}</td><td className="num mono">{c.latencyMs.toLocaleString()} ms</td><td>{c.error}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
