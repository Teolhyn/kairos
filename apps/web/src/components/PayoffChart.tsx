/**
 * P&L-at-expiry chart. Pure SVG: a white payoff line, blue where it pays,
 * pink where it costs, hairline grid. Hover (or touch) reads the P&L at any
 * price. Point arrays have a fixed length, so shapes can morph (`animate`).
 */
import { useEffect, useId, useRef, useState, type PointerEvent } from "react";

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
  /** Formats prices (x axis and readout). */
  format?: (n: number) => string;
  /** Formats P&L in the readout. */
  formatPnl?: (n: number) => string;
}

const N = 120;
const UP = "var(--up)";
const DOWN = "var(--down)";
const INK = "#ffffff";
const MUTED = "var(--muted-foreground)";
const RULE = "var(--rule)";

function sample(fn: (s: number) => number, lo: number, hi: number): number[] {
  return Array.from({ length: N }, (_, i) => fn(lo + ((hi - lo) * i) / (N - 1)));
}

const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(2)}`;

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
  formatPnl = signed,
}: PayoffChartProps) {
  const target = sample(pnl, lo, hi);
  const [ys, setYs] = useState(target);
  const from = useRef(target);
  const key = target.map((v) => v.toFixed(6)).join(",");
  const id = useId().replace(/:/g, "");
  // Draw in real pixels so text and strokes stay crisp at any width.
  const box = useRef<SVGSVGElement>(null);
  const [W, setW] = useState(600);
  const [hover, setHover] = useState<number>();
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
      const k = Math.min(1, (t - start) / 420);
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
  const pad = { l: 0, r: 0, t: 26, b: 24 };
  const [y0, y1] = yRange ?? [Math.min(0, ...target), Math.max(0, ...target)];
  const span = y1 - y0 || 1;
  const yMin = y0 - span * 0.14;
  const yMax = y1 + span * 0.14;
  const X = (s: number) => pad.l + ((s - lo) / (hi - lo)) * (W - pad.l - pad.r);
  const S = (x: number) => lo + ((x - pad.l) / (W - pad.l - pad.r)) * (hi - lo);
  const Y = (v: number) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * (H - pad.t - pad.b);
  const xs = ys.map((_, i) => X(lo + ((hi - lo) * i) / (N - 1)));
  const line = ys.map((v, i) => `${i ? "L" : "M"}${xs[i].toFixed(1)},${Y(v).toFixed(1)}`).join("");
  const zero = Y(0);
  const area = `${line}L${xs[N - 1].toFixed(1)},${zero.toFixed(1)}L${xs[0].toFixed(1)},${zero.toFixed(1)}Z`;
  const ticks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4);

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(W, ((e.clientX - r.left) / r.width) * W));
    setHover(S(x));
  };
  const hv = hover !== undefined ? pnl(hover) : 0;
  const hx = hover !== undefined ? X(hover) : 0;
  const flip = hx > W - 150;

  return (
    <svg
      ref={box}
      className="block h-auto w-full touch-pan-y overflow-visible tabular-nums select-none"
      width="100%"
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label="Profit and loss at expiry"
      onPointerMove={onMove}
      onPointerDown={onMove}
      onPointerLeave={() => setHover(undefined)}
    >
      <defs>
        <linearGradient id={`${id}-up`} x1="0" x2="0" y1={pad.t} y2={zero} gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={UP} stopOpacity="0.55" />
          <stop offset="1" stopColor={UP} stopOpacity="0.08" />
        </linearGradient>
        <linearGradient id={`${id}-down`} x1="0" x2="0" y1={zero} y2={H - pad.b} gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor={DOWN} stopOpacity="0.06" />
          <stop offset="1" stopColor={DOWN} stopOpacity="0.4" />
        </linearGradient>
        <clipPath id={`${id}-pos`}>
          <rect x="0" y="0" width={W} height={Math.max(0, zero)} />
        </clipPath>
        <clipPath id={`${id}-neg`}>
          <rect x="0" y={zero} width={W} height={Math.max(0, H - zero)} />
        </clipPath>
      </defs>

      {ticks.map((t, i) => (
        <g key={t}>
          <line x1={X(t)} x2={X(t)} y1={pad.t} y2={H - pad.b} stroke={RULE} strokeWidth="1" vectorEffect="non-scaling-stroke" />
          <text
            x={X(t)}
            y={H - 6}
            fill={MUTED}
            fontSize={10}
           
            textAnchor={i === 0 ? "start" : i === ticks.length - 1 ? "end" : "middle"}
          >
            {format(t)}
          </text>
        </g>
      ))}

      <path d={area} fill={`url(#${id}-up)`} clipPath={`url(#${id}-pos)`} />
      <path d={area} fill={`url(#${id}-down)`} clipPath={`url(#${id}-neg)`} />
      <line x1={0} x2={W} y1={zero} y2={zero} stroke="rgba(255,255,255,0.35)" strokeWidth="1" vectorEffect="non-scaling-stroke" />

      {marks.map((m) => (
        <g key={m.label + m.at}>
          <line x1={X(m.at)} x2={X(m.at)} y1={pad.t - 6} y2={H - pad.b} stroke="rgba(255,255,255,0.3)" strokeDasharray="1 3" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          <text x={X(m.at)} y={pad.t - 10} fill={MUTED} fontSize={10} textAnchor="middle">
            {m.label}
          </text>
        </g>
      ))}

      {spot !== undefined && spot >= lo && spot <= hi && (
        <g>
          <line x1={X(spot)} x2={X(spot)} y1={pad.t} y2={H - pad.b} stroke={INK} strokeOpacity="0.7" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          <rect x={X(spot) - 18} y={H - pad.b - 15} width={36} height={14} fill="#000" />
          <text x={X(spot)} y={H - pad.b - 5} fill={INK} fontSize={10} textAnchor="middle">
            spot
          </text>
        </g>
      )}

      <path d={line} fill="none" stroke={INK} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />

      {hover !== undefined && (
        <g pointerEvents="none">
          <line x1={hx} x2={hx} y1={pad.t} y2={H - pad.b} stroke={INK} strokeOpacity="0.5" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          <circle cx={hx} cy={Y(hv)} r={4} fill="#000" stroke={hv >= 0 ? UP : DOWN} strokeWidth="2" />
          <g transform={`translate(${flip ? hx - 8 : hx + 8}, ${pad.t})`}>
            <rect x={flip ? -132 : 0} y={0} width={132} height={36} fill="#000" stroke="rgba(255,255,255,0.25)" />
            <text x={flip ? -124 : 8} y={14} fill={MUTED} fontSize={10}>
              at {format(hover)}
            </text>
            <text x={flip ? -124 : 8} y={29} fill={hv >= 0 ? UP : DOWN} fontSize={12} fontWeight={600}>
              {formatPnl(hv)}
            </text>
          </g>
        </g>
      )}
    </svg>
  );
}
