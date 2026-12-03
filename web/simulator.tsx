import { useState } from 'react';
import { CHANNEL_TYPES, SERVICES } from '../shared/catalog.ts';
import { can } from '../shared/rules.ts';
import { SCENARIOS } from '../shared/simulator.ts';
import type { ScenarioKey, SimSettings } from '../shared/types.ts';
import type { SimulatorView } from './client.ts';
import { Button, Loaded, channel, useApp, useLoad, when } from './ui.tsx';

export function Simulator() {
  const { client } = useApp();
  const state = useLoad(() => client.simulator());
  return <Loaded state={state}>{(s) => (s.available ? <Settings saved={s} /> : <p className="notice">Simulation is turned off on this server.</p>)}</Loaded>;
}

const MIX = [['successPct', 'Success'], ['failedPct', 'Failed'], ['pendingPct', 'Pending'], ['timeoutPct', 'Timeout']] as const;

function Settings({ saved }: { saved: SimulatorView }) {
  const { client, user, run } = useApp();
  // Edits stay local until applied, so the background refresh does not overwrite typing.
  const [draft, setDraft] = useState<Partial<SimSettings>>({});
  const s: SimSettings = { ...saved, ...draft };
  const set = (patch: Partial<SimSettings>) => setDraft({ ...draft, ...patch });
  const allowed = can(user.role, 'simulate');
  const total = s.successPct + s.failedPct + s.pendingPct + s.timeoutPct;
  const dirty = Object.keys(draft).length > 0;
  const apply = (patch: Partial<SimSettings>) => void run(() => client.updateSimulator(patch)).then((ok) => ok && setDraft({}));
  const number = (key: 'perMinute' | 'minNaira' | 'maxNaira' | 'autoReversalPct' | (typeof MIX)[number][0], label: string, min: number, max: number) => (
    <label>{label}<input id={key} type="number" min={min} max={max} value={Number.isNaN(s[key]) ? '' : s[key]} disabled={!allowed} onChange={(e) => set({ [key]: e.target.value === '' ? Number.NaN : Number(e.target.value) })} /></label>
  );
  return (
    <>
      <p className="muted">Creates fictional payments with controlled randomness, so every screen has something to react to. Not part of a real bank deployment.</p>
      <div className="split">
        <section className="actions">
          <h3>{saved.enabled ? 'Running' : 'Paused'}: {SCENARIOS[saved.scenario].label}</h3>
          <p className="muted">{SCENARIOS[saved.scenario].does} Last step {when(saved.lastTickAt)}.</p>
          <div className="row">
            <Button permission="simulate" kind="primary" onClick={() => apply({ enabled: !saved.enabled })}>{saved.enabled ? 'Pause' : 'Resume'}</Button>
            <Button permission="simulate" onClick={() => void run(() => client.incident())}>Inject outage now</Button>
          </div>
          {!allowed && <p className="muted">Switch to an operations or engineer role to change the simulation.</p>}
        </section>
        <section>
          <h3>Scenario</h3>
          <div className="form">
            <label>Scenario
              <select id="sim-scenario" value={s.scenario} disabled={!allowed} onChange={(e) => {
                const key = e.target.value as ScenarioKey;
                set({ scenario: key, ...SCENARIOS[key].rates });
              }}>
                {(Object.keys(SCENARIOS) as ScenarioKey[]).map((k) => <option key={k} value={k}>{SCENARIOS[k].label}</option>)}
              </select>
            </label>
            <p className="muted">{SCENARIOS[s.scenario].does}</p>
            <label>Service affected{!SCENARIOS[s.scenario].health && ' (used by incident scenarios only)'}
              <select id="sim-service" value={s.incidentService} disabled={!allowed || !SCENARIOS[s.scenario].health} onChange={(e) => set({ incidentService: e.target.value })}>
                {SERVICES.map((x) => <option key={x} value={x}>{x}</option>)}
              </select>
            </label>
          </div>
        </section>
      </div>
      <div className="split">
        <section>
          <h3>Traffic</h3>
          <div className="grid">
            {number('perMinute', 'Transactions per minute', 1, 20)}
            {number('minNaira', 'Smallest amount (₦)', 100, 10_000_000)}
            {number('maxNaira', 'Largest amount (₦)', 100, 10_000_000)}
          </div>
          <fieldset disabled={!allowed}>
            <legend>Payment types</legend>
            <div className="grid">
              {CHANNEL_TYPES.map((c) => (
                <label key={c} className="check">
                  <input id={`ch-${c}`} type="checkbox" checked={s.channels.includes(c)} onChange={(e) => set({ channels: e.target.checked ? [...s.channels, c] : s.channels.filter((x) => x !== c) })} />
                  {channel(c)}
                </label>
              ))}
            </div>
          </fieldset>
          <p className="muted">Each channel always uses its own provider service.</p>
        </section>
        <section>
          <h3>Outcome mix (%)</h3>
          <div className="grid">{MIX.map(([key, label]) => <div key={key}>{number(key, label, 0, 100)}</div>)}</div>
          <p className={total === 100 ? 'muted' : 'notice bad'}>Total {Number.isNaN(total) ? '—' : total}%. It must be 100%.</p>
          <h3>Reversals</h3>
          <div className="grid">{number('autoReversalPct', 'Eligible failures reversed automatically (%)', 0, 100)}</div>
          <p className="muted">Automatic reversal only happens when every verification check passes.</p>
        </section>
      </div>
      <div className="row">
        <Button permission="simulate" kind="primary" disabled={!dirty || total !== 100} onClick={() => apply(draft)}>Apply settings</Button>
        <button type="button" disabled={!dirty} onClick={() => setDraft({})}>Discard changes</button>
      </div>
    </>
  );
}
