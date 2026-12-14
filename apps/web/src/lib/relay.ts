/** Typed access to the relay service (market snapshot, RFQ, faucet, vaults). */
import type { QuoteRequest, QuoteResponse } from "@kairos/sdk";
import { RELAY } from "./deployment";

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

export interface Snapshot {
  updatedAt: number;
  spots: Record<string, number>;
  series: SeriesView[];
  stats: { bookPremium: number; bookFees: number; bookTrades: number; rfqFills: number; rfqPremium: number };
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
    params: { min_otm_bps: number; min_expiry_secs: string; max_expiry_secs: string; deposit_cap: string };
  };
  round?: { index: number; series_id: number; strike: string; expiry: string; amount: string; collateral: string; premium: string; started_at: string };
  history: {
    index: number;
    series_id: number;
    strike: string;
    settlement_price: string;
    started_at: string;
    expiry: string;
    collateral: string;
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

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${RELAY}${path}`, {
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
  faucet: (address: string) => call<{ hash: string; amounts: Record<string, string> }>("/faucet", { address }),
};
