// A single-series line chart: one axis, a limit line, and a hover readout.
import { useState, type PointerEvent } from 'react';

const W = 340;
const H = 96;
const LEFT = 4;
const RIGHT = 4;
const TOP = 8;
const BOTTOM = 6;
const hour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', minute: '2-digit' });

export function LineChart({ title, unit, limit, points }: { title: string; unit: string; limit: number; points: { at: string; value: number }[] }) {
  const [active, setActive] = useState<number | null>(null);
  if (!points.length) return <p className="muted">{title}: no data.</p>;
  const max = Math.max(limit * 1.2, ...points.map((p) => p.value));
  const x = (i: number) => LEFT + (i / Math.max(points.length - 1, 1)) * (W - LEFT - RIGHT);
  const y = (v: number) => TOP + (1 - v / max) * (H - TOP - BOTTOM);
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join('');
  const i = active ?? points.length - 1;
  const point = points[i]!;
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const at = ((e.clientX - box.left) / box.width) * W;
    setActive(Math.max(0, Math.min(points.length - 1, Math.round(((at - LEFT) / (W - LEFT - RIGHT)) * (points.length - 1)))));
  };
  const fmt = (v: number) => `${v.toLocaleString()}${unit}`;
  return (
    <figure className="chart">
      <figcaption>
        <span>{title}</span>
        <span className="mono">{active === null ? 'Latest' : hour.format(new Date(point.at))} <b>{fmt(point.value)}</b></span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}. Latest ${fmt(points.at(-1)!.value)}, highest ${fmt(Math.max(...points.map((p) => p.value)))}, limit ${fmt(limit)}.`}
        onPointerMove={move} onPointerLeave={() => setActive(null)}>
        <line className="axis" x1={LEFT} x2={W - RIGHT} y1={y(0)} y2={y(0)} />
        <line className="limit" x1={LEFT} x2={W - RIGHT} y1={y(limit)} y2={y(limit)} />
        <path className="area" d={`${path}L${x(points.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z`} />
        <path className="line" d={path} />
        {active !== null && <line className="cross" x1={x(i)} x2={x(i)} y1={TOP} y2={y(0)} />}
        <circle className="dot" cx={x(i)} cy={y(point.value)} r="4" />
      </svg>
      <div className="scale muted mono"><span>24 h ago</span><span>Limit {fmt(limit)}</span><span>Now</span></div>
    </figure>
  );
}
