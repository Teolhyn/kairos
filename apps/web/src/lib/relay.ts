/** Typed access to the relay service (market snapshot, RFQ, faucet, vaults). */
import type { QuoteRequest, QuoteResponse, SponsoredCall, SponsoredResult } from "@kairos/sdk";
import { FAUCET, RELAY } from "./deployment";

export interface SeriesView {
  id: number;
  name: string;
  underlying: string;
  kind: number;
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

/** Why a vault auction is or is not selling. */
export type AuctionGuard = "open" | "spot_moved" | "not_otm" | "closed" | "sold_out" | "stale";

/** A vault's live auction. Amounts are raw 7-decimal strings in the vault asset. */
export interface AuctionView {
  vaultId: string;
  vaultName: string;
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
  price: string;
  startRate: string;
  floorRate: string;
  /** The vault's on-chain value per option (raw, vault asset) and the volatility (bps) behind it. */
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

/** One fill of a vault auction. */
export interface SaleView {
  id: string;
  buyer: string;
  amount: number;
  /** Price per option in the vault asset. */
  price: number;
  ts: number;
}

export interface Snapshot {
  updatedAt: number;
  spots: Record<string, number>;
  series: SeriesView[];
  auctions?: AuctionView[];
  stats: { bookPremium: number; bookFees: number; bookTrades: number; rfqFills: number; rfqPremium: number };
}

export interface VaultParamsView {
  min_otm_bps: number;
  max_otm_bps: number;
  min_expiry_secs: string;
  max_expiry_secs: string;
  start_mult_bps: number;
  floor_mult_bps: number;
  vol_mult_bps: number;
  min_vol_bps: number;
  max_vol_bps: number;
  vol_records: number;
  min_vol_samples: number;
  auction_secs: string;
  max_spot_move_bps: number;
  min_fill_bps: number;
  deposit_cap: string;
}

export interface RoundView {
  index: number;
  series_id: number;
  strike: string;
  expiry: string;
  size: string;
  sold: string;
  collateral: string;
  proceeds: string;
  premium: string;
  start_rate: string;
  floor_rate: string;
  value: string;
  vol_bps: number;
  auction_start: string;
  spot_ref: string;
  started_at: string;
  assets_at_start: string;
}

export interface VaultRow {
  id: string;
  name: string;
  underlying: string;
  strategy: "call" | "put";
  asset: string;
  info: {
    total_assets: string;
    total_shares: string;
    pending_deposits: string;
    queued_shares: string;
    pps: string;
    epoch: number;
    round_active: boolean;
    rounds_completed: number;
    params: VaultParamsView;
  };
  round?: RoundView | null;
  auction?: AuctionView | null;
  sales?: SaleView[];
  history: {
    index: number;
    series_id: number;
    strike: string;
    settlement_price: string;
    started_at: string;
    expiry: string;
    size: string;
    sold: string;
    collateral: string;
    proceeds: string;
    premium: string;
    loss: string;
    pps_start: string;
    pps_end: string;
  }[];
}

/** Average-cost entry for one series, from the relay's fill indexer. */
export interface EntryView {
  seriesId: number;
  net: number;
  avgEntry: number;
  realized: number;
  fills: number;
  approx: boolean;
}

async function call<T>(path: string, body?: unknown, base = RELAY): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error ?? `relay ${res.status}`), { missing: json.missing });
  return json as T;
}

export const relay = {
  markets: () => call<Snapshot>("/markets"),
  vaults: () => call<VaultRow[]>("/vaults"),
  quote: (req: QuoteRequest) => call<QuoteResponse>("/rfq/quote", req),
  sign: (quoteId: string, tx: string) => call<{ tx: string }>("/rfq/sign", { quoteId, tx }),
  entries: (address: string) => call<Record<number, EntryView>>(`/entries/${address}`),
  faucet: (address: string) => call<{ amounts: Record<string, string> }>("/faucet", { address }, FAUCET),
  /** Submits a smart wallet's signed call; the relay pays the fee. */
  sponsor: async (c: SponsoredCall) => (await call<{ data: SponsoredResult }>("/sponsor", c)).data,
};
