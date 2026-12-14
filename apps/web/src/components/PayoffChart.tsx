/**
 * P&L-at-expiry chart. Pure SVG, hairline grid, one signal line.
 * Point arrays have a fixed length, so shapes can morph smoothly (`animate`).
 */
import { useEffect, useId, useRef, useState } from "react";

export interface PayoffChartProps {
  /** P&L per unit at each spot. */
  pnl: (spot: number) => number;
  lo: number;
  hi: number;
  spot?: number;
  marks?: { at: number; label: string }[];
  height?: number;
  animate?: boolean;
  /** Fixed y-range; computed from the curve when omitted. */
  yRange?: [number, number];
  format?: (n: number) => string;
  theme?: "light" | "dark";
}

const N = 120;

function sample(fn: (s: number) => number, lo: number, hi: number): number[] {
  return Array.from({ length: N }, (_, i) => fn(lo + ((hi - lo) * i) / (N - 1)));
}

export function PayoffChart({
  pnl,
  lo,
  hi,
  spot,
  marks = [],
  height = 260,
  animate = false,
  yRange,
  format = (n) => n.toFixed(2),
  theme = "light",
}: PayoffChartProps) {
  const target = sample(pnl, lo, hi);
  const [ys, setYs] = useState(target);
  const from = useRef(target);
  const key = target.map((v) => v.toFixed(6)).join(",");
  const hatch = useId().replace(/:/g, "");
  // Draw in real pixels so text and strokes stay crisp at any width.
  const box = useRef<SVGSVGElement>(null);
  const [W, setW] = useState(600);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e.contentRect.width > 0 && setW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!animate) {
      setYs(target);
      from.current = target;
      return;
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / 450);
      const e = 1 - Math.pow(1 - k, 3);
      const cur = target.map((v, i) => a[i] + (v - a[i]) * e);
      setYs(cur);
      from.current = cur;
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, animate]);

  const H = height;
  const pad = { l: 8, r: 8, t: 18, b: 26 };
  const [y0, y1] = yRange ?? [Math.min(0, ...target), Math.max(0, ...target)];
  const span = y1 - y0 || 1;
  const yMin = y0 - span * 0.12;
  const yMax = y1 + span * 0.12;
  const X = (s: number) => pad.l + ((s - lo) / (hi - lo)) * (W - pad.l - pad.r);
  const Y = (v: number) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * (H - pad.t - pad.b);
  const xs = ys.map((_, i) => X(lo + ((hi - lo) * i) / (N - 1)));
  const line = ys.map((v, i) => `${i ? "L" : "M"}${xs[i].toFixed(1)},${Y(v).toFixed(1)}`).join("");
  const zero = Y(0);
  const area = `${line}L${xs[N - 1].toFixed(1)},${zero.toFixed(1)}L${xs[0].toFixed(1)},${zero.toFixed(1)}Z`;
  const ink = theme === "dark" ? "var(--d-ink)" : "var(--ink)";
  const rule = theme === "dark" ? "var(--d-rule)" : "var(--rule)";
  const muted = theme === "dark" ? "var(--d-muted)" : "var(--muted)";
  const ticks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4);

  return (
    <svg ref={box} className="payoff" width="100%" height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Profit and loss at expiry">
      <defs>
        <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" stroke={muted} strokeWidth="1" opacity="0.35" />
        </pattern>
        <clipPath id={`${hatch}-pos`}>
          <rect x="0" y="0" width={W} height={zero} />
        </clipPath>
        <clipPath id={`${hatch}-neg`}>
          <rect x="0" y={zero} width={W} height={H - zero} />
        </clipPath>
      </defs>
      {ticks.map((t, i) => (
        <g key={t}>
          <line x1={X(t)} x2={X(t)} y1={pad.t} y2={H - pad.b} stroke={rule} strokeWidth="1" vectorEffect="non-scaling-stroke" />
          <text x={X(t)} y={H - 8} fill={muted} className="payoff-tick" textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}>
            {format(t)}
          </text>
        </g>
      ))}
      <path d={area} fill="var(--signal)" opacity="0.10" clipPath={`url(#${hatch}-pos)`} />
      <path d={area} fill={`url(#${hatch})`} clipPath={`url(#${hatch}-neg)`} />
      <line x1={pad.l} x2={W - pad.r} y1={zero} y2={zero} stroke={ink} strokeWidth="1" vectorEffect="non-scaling-stroke" />
      {marks.map((m) => (
        <g key={m.label + m.at}>
          <line x1={X(m.at)} x2={X(m.at)} y1={pad.t} y2={H - pad.b} stroke={ink} strokeDasharray="2 4" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          <text x={X(m.at) + 4} y={pad.t + 10} fill={muted} className="payoff-tick">
            {m.label}
          </text>
        </g>
      ))}
      {spot !== undefined && spot >= lo && spot <= hi && (
        <g>
          <line x1={X(spot)} x2={X(spot)} y1={pad.t} y2={H - pad.b} stroke="var(--signal)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          <text x={X(spot) + 4} y={H - pad.b - 6} fill="var(--signal)" className="payoff-tick">
            spot
          </text>
        </g>
      )}
      <path d={line} fill="none" stroke="var(--signal)" strokeWidth="2.25" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}
