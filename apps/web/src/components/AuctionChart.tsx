/**
 * A vault auction's price path on the chart paper: a white line falling from
 * the start to the floor and then flat, solid up to now and faint after; a
 * dashed line at the vault's on-chain value of the option; a blue dot for
 * the price now, and a blue mark per fill sized by amount.
 * Only this component ticks every second.
 */
import { useEffect, useRef, useState } from "react";
import { fmtDuration, pathEnds, priceAt } from "@/lib/auction";
import { useNow } from "@/lib/hooks";
import type { AuctionView, SaleView } from "@/lib/relay";

const INK = "#ffffff";
const UP = "var(--up)";
const MUTED = "var(--muted-foreground)";
const RULE = "var(--rule)";

const n7 = (v: bigint) => Number(v) / 1e7;
const clock = (ts: number) => new Date(ts * 1000).toISOString().slice(11, 16);

export function AuctionChart({ a, sales = [], digits = 4, height = 150 }: { a: AuctionView; sales?: SaleView[]; digits?: number; height?: number }) {
  const now = useNow(1000);
  const box = useRef<SVGSVGElement>(null);
  const [W, setW] = useState(480);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e.contentRect.width > 0 && setW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const H = height;
  const pad = { l: 2, r: 2, t: 22, b: 22 };
  const { start, floor } = pathEnds(a);
  const [p0, pf] = [n7(start), n7(floor)];
  const value = n7(BigInt(a.value));
  const atFloor = a.auctionStart + a.auctionSecs;
  const t0 = a.startedAt;
  const t1 = Math.max(atFloor + a.auctionSecs * 0.3, now + 60);
  const yMax = p0 * 1.12 || 1;
  const X = (t: number) => pad.l + ((t - t0) / (t1 - t0)) * (W - pad.l - pad.r);
  const Y = (v: number) => pad.t + (1 - v / yMax) * (H - pad.t - pad.b);

  const tNow = Math.min(Math.max(now, a.auctionStart), t1);
  const pNow = n7(priceAt(a, now));
  // Path points: start, floor reached, chart end.
  const pts: [number, number][] = [
    [a.auctionStart, p0],
    [atFloor, pf],
    [t1, pf],
  ];
  const seg = (from: number, to: number) => {
    const out: [number, number][] = [];
    const at = (t: number) => (t >= atFloor ? pf : p0 + ((pf - p0) * (t - a.auctionStart)) / a.auctionSecs);
    out.push([from, at(from)]);
    for (const [t, v] of pts) if (t > from && t < to) out.push([t, v]);
    out.push([to, at(to)]);
    return out.map(([t, v], i) => `${i ? "L" : "M"}${X(t).toFixed(1)},${Y(v).toFixed(1)}`).join("");
  };
  const maxSale = Math.max(1, ...sales.map((s) => s.amount));
  const repriced = a.auctionStart > a.startedAt + 1;

  return (
    <svg
      ref={box}
      className="block w-full overflow-visible tabular-nums select-none"
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`Auction price ${pNow.toFixed(digits)} ${a.asset} per option, falling to ${pf.toFixed(digits)}`}
    >
      {/* Floor */}
      <line x1={0} x2={W} y1={Y(pf)} y2={Y(pf)} stroke={MUTED} strokeOpacity={0.6} strokeDasharray="3 4" />
      <text x={W - 2} y={Y(pf) - 5} textAnchor="end" fontSize={10} fill={MUTED}>
        floor {pf.toFixed(digits)}
      </text>
      <line x1={0} x2={W} y1={Y(0)} y2={Y(0)} stroke={RULE} />
      {/* The vault's own value of the option */}
      {value > 0 && value < yMax && (
        <g>
          <line x1={0} x2={W} y1={Y(value)} y2={Y(value)} stroke={INK} strokeOpacity={0.35} strokeDasharray="1 3" />
          <text x={W - 2} y={Y(value) - 5} textAnchor="end" fontSize={10} fill={MUTED}>
            value {value.toFixed(digits)}
          </text>
        </g>
      )}

      {repriced && (
        <g>
          <line x1={X(a.auctionStart)} x2={X(a.auctionStart)} y1={pad.t} y2={H - pad.b} stroke={MUTED} strokeOpacity={0.4} />
          <text x={X(a.auctionStart) + 4} y={H - pad.b - 4} fontSize={10} fill={MUTED}>
            re-priced
          </text>
        </g>
      )}

      {/* Price path: solid up to now, faint ahead. */}
      <path d={seg(a.auctionStart, tNow)} fill="none" stroke={INK} strokeWidth={1.5} strokeLinejoin="round" />
      {tNow < t1 && <path d={seg(tNow, t1)} fill="none" stroke={INK} strokeOpacity={0.25} strokeWidth={1.5} strokeDasharray="2 3" />}

      {/* Fills */}
      {sales.map((s) => (
        <circle key={s.id} cx={X(s.ts)} cy={Y(s.price)} r={3 + 5 * Math.sqrt(s.amount / maxSale)} fill={UP} fillOpacity={0.35} stroke={UP}>
          <title>{`${s.amount.toLocaleString("en-US", { maximumFractionDigits: 4 })} options at ${s.price.toFixed(digits)} ${a.asset}, ${clock(s.ts)} UTC`}</title>
        </circle>
      ))}

      {/* Now */}
      <circle cx={X(tNow)} cy={Y(pNow)} r={7} fill={UP} fillOpacity={0.18} />
      <circle cx={X(tNow)} cy={Y(pNow)} r={3.5} fill={UP} />

      <text x={X(a.auctionStart) + 2} y={pad.t - 8} fontSize={10} fill={MUTED}>
        start {p0.toFixed(digits)}
      </text>
      <text x={2} y={H - 6} fontSize={10} fill={MUTED}>
        {clock(t0)}
      </text>
      <text x={Math.min(Math.max(X(atFloor), 60), W - 60)} y={H - 6} textAnchor="middle" fontSize={10} fill={MUTED}>
        {now < atFloor ? `floor in ${fmtDuration(atFloor - now)}` : `floor since ${clock(atFloor)}`}
      </text>
    </svg>
  );
}
