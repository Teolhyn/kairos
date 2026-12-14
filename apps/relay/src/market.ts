/**
 * Market snapshot: series, spots, top of book, fair value and Greeks,
 * refreshed in the background so UIs make one request instead of hundreds
 * of simulations.
 */
import {
  OptionKind,
  priceSeries,
  seriesName,
  smileVol,
  toNumber,
  type Series,
} from "@kairos/sdk";
import { deployment, log, pool, reader } from "./env.js";

export interface SeriesView {
  id: number;
  name: string;
  underlying: string;
  kind: OptionKind;
  strike: number;
  strike2: number;
  expiry: number;
  collateralToken: string;
  bid: number;
  bidSize: number;
  ask: number;
  askSize: number;
  last: number;
  volume: number;
  openInterest: number;
  fair: number;
  iv: number;
  delta: number;
  gamma: number;
  vega: number;
  theta: number;
  settlement?: number;
}

export interface Snapshot {
  updatedAt: number;
  spots: Record<string, number>;
  series: SeriesView[];
  stats: { bookPremium: number; bookFees: number; bookTrades: number; rfqFills: number; rfqPremium: number };
}

let series: Series[] = [];
let snapshot: Snapshot = {
  updatedAt: 0,
  spots: {},
  series: [],
  stats: { bookPremium: 0, bookFees: 0, bookTrades: 0, rfqFills: 0, rfqPremium: 0 },
};
const settlements = new Map<number, number>();

export const getSnapshot = () => snapshot;
export const getSeries = () => series;
export const spotOf = (u: string) => snapshot.spots[u];

/** Re-reads the series list (cheap: one call per 100 series). */
export async function refreshSeries() {
  series = await reader.listSeries();
  return series;
}

export function fairValue(s: Series, spot: number, now = Date.now() / 1000) {
  const strike = toNumber(s.strike);
  const strike2 = toNumber(s.strike2);
  const g = priceSeries(s.kind, s.underlying, spot, strike, strike2, s.expiry - now);
  return { ...g, iv: smileVol(s.underlying, spot, strike) };
}

export async function refreshSnapshot() {
  const now = Date.now() / 1000;
  const spots: Record<string, number> = {};
  for (const u of deployment.underlyings) {
    try {
      spots[u] = toNumber(await reader.spot(u));
    } catch (e) {
      spots[u] = snapshot.spots[u] ?? 0;
      log("market", `spot ${u} unavailable: ${(e as Error).message}`);
    }
  }
  if (series.length === 0) await refreshSeries();
  // Live series plus anything expired in the last 3 days (for portfolios).
  const visible = series.filter((s) => s.expiry > now - 3 * 86_400);
  const views = await pool(visible, 8, async (s): Promise<SeriesView> => {
    const live = s.expiry > now;
    const [top, stats, totals] = await Promise.all([
      live ? reader.top(s.id).catch(() => null) : null,
      reader.seriesStats(s.id).catch(() => null),
      reader.totals(s.id).catch(() => null),
    ]);
    if (!live && !settlements.has(s.id)) {
      const st = await reader.settlement(s.id).catch(() => null);
      if (st) settlements.set(s.id, toNumber(BigInt(st.price)));
    }
    const spot = spots[s.underlying] || 1;
    const f = fairValue(s, spot, now);
    return {
      id: s.id,
      name: seriesName(s),
      underlying: s.underlying,
      kind: s.kind,
      strike: toNumber(s.strike),
      strike2: toNumber(s.strike2),
      expiry: s.expiry,
      collateralToken: s.collateralToken,
      bid: top ? toNumber(BigInt(top.bid)) : 0,
      bidSize: top ? toNumber(BigInt(top.bid_size)) : 0,
      ask: top ? toNumber(BigInt(top.ask)) : 0,
      askSize: top ? toNumber(BigInt(top.ask_size)) : 0,
      last: stats ? toNumber(BigInt(stats.last_price)) : 0,
      volume: stats ? toNumber(BigInt(stats.volume)) : 0,
      openInterest: totals ? toNumber(BigInt(totals.long)) : 0,
      fair: live ? f.price : 0,
      iv: f.iv,
      delta: f.delta,
      gamma: f.gamma,
      vega: f.vega,
      theta: f.theta,
      settlement: settlements.get(s.id),
    };
  });
  const [book, rfq] = await Promise.all([reader.bookStats().catch(() => null), reader.rfqStats().catch(() => null)]);
  snapshot = {
    updatedAt: Date.now(),
    spots,
    series: views,
    stats: {
      bookPremium: book ? toNumber(BigInt(book.premium)) : 0,
      bookFees: book ? toNumber(BigInt(book.fees)) : 0,
      bookTrades: book ? Number(book.trades) : 0,
      rfqFills: rfq ? Number(rfq.fills) : 0,
      rfqPremium: rfq ? toNumber(BigInt(rfq.usdc_premium)) : 0,
    },
  };
}
