/**
 * Market snapshot: series, spots, top of book, fair value and Greeks,
 * refreshed in the background so UIs make one request instead of hundreds
 * of simulations.
 */
import { OptionKind, seriesName, toNumber, type Series } from "@kairos/sdk";
import { deployment, log, pool, reader } from "./env.js";
import { fairValue } from "./fair.js";

export { fairValue };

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

/** Why a vault auction is or is not selling (mirrors the vault's `Guard`). */
export type AuctionGuard = "open" | "spot_moved" | "not_otm" | "closed" | "sold_out" | "stale";
const GUARDS: AuctionGuard[] = ["open", "spot_moved", "not_otm", "closed", "sold_out", "stale"];

/**
 * A vault's live auction. Raw on-chain values (7-decimal strings) so the UI
 * can recompute the ticking price exactly with `auctionPrice`.
 */
export interface AuctionView {
  vaultId: string;
  vaultName: string;
  /** Asset the price is paid in. */
  asset: string;
  strategy: "call" | "put";
  round: number;
  seriesId: number;
  strike: string;
  expiry: number;
  size: string;
  sold: string;
  remaining: string;
  minFill: string;
  /** Price per option at `updatedAt`, vault asset. */
  price: string;
  startRate: string;
  floorRate: string;
  /** The vault's on-chain value per option (vault asset) and the volatility (bps) it used. */
  value: string;
  volBps: number;
  startMultBps: number;
  floorMultBps: number;
  volRecords: number;
  auctionStart: number;
  auctionSecs: number;
  startedAt: number;
  spotRef: string;
  maxSpotMoveBps: number;
  guard: AuctionGuard;
}

export interface Snapshot {
  updatedAt: number;
  spots: Record<string, number>;
  series: SeriesView[];
  auctions: AuctionView[];
  stats: { bookPremium: number; bookFees: number; bookTrades: number; rfqFills: number; rfqPremium: number };
}

let series: Series[] = [];
let snapshot: Snapshot = {
  updatedAt: 0,
  spots: {},
  series: [],
  auctions: [],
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
  const [book, rfq, auctions] = await Promise.all([
    reader.bookStats().catch(() => null),
    reader.rfqStats().catch(() => null),
    readAuctions(),
  ]);
  snapshot = {
    updatedAt: Date.now(),
    spots,
    series: views,
    auctions,
    stats: {
      bookPremium: book ? toNumber(BigInt(book.premium)) : 0,
      bookFees: book ? toNumber(BigInt(book.fees)) : 0,
      bookTrades: book ? Number(book.trades) : 0,
      rfqFills: rfq ? Number(rfq.fills) : 0,
      rfqPremium: rfq ? toNumber(BigInt(rfq.usdc_premium)) : 0,
    },
  };
}

/** Every vault's live auction (vaults between rounds are left out). */
export async function readAuctions(): Promise<AuctionView[]> {
  const out = await Promise.all(
    deployment.vaults.map(async (v): Promise<AuctionView | null> => {
      const [round, auction, info] = await Promise.all([reader.vaultRound(v.id), reader.vaultAuction(v.id), reader.vaultInfo(v.id)]);
      if (!round || !auction) return null;
      return {
        vaultId: v.id,
        vaultName: v.name,
        asset: v.asset,
        strategy: v.strategy,
        round: round.index,
        seriesId: round.series_id,
        strike: String(round.strike),
        expiry: Number(round.expiry),
        size: String(round.size),
        sold: String(round.sold),
        remaining: String(auction.remaining),
        minFill: String(auction.min_fill),
        price: String(auction.price),
        startRate: String(round.start_rate),
        floorRate: String(round.floor_rate),
        value: String(round.value),
        volBps: Number(round.vol_bps),
        startMultBps: Number(info.params.start_mult_bps),
        floorMultBps: Number(info.params.floor_mult_bps),
        volRecords: Number(info.params.vol_records),
        auctionStart: Number(round.auction_start),
        auctionSecs: Number(info.params.auction_secs),
        startedAt: Number(round.started_at),
        spotRef: String(round.spot_ref),
        maxSpotMoveBps: Number(info.params.max_spot_move_bps),
        guard: GUARDS[Number(auction.guard)] ?? "stale",
      };
    }).map((p) => p.catch((e) => (log("market", `auction read failed: ${(e as Error).message}`), null))),
  );
  return out.filter((a): a is AuctionView => a !== null);
}
