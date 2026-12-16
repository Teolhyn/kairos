/** Vault auction helpers: the live price, exactly as the vault computes it, and plain-language guard states. */
import { OptionKind, auctionPrice } from "@kairos/sdk";
import type { AuctionGuard, AuctionView } from "./relay";

const n7 = (v: string | bigint) => Number(v) / 1e7;

/** Price per option (raw, vault asset) at unix time `now`. */
export function priceAt(a: AuctionView, now: number): bigint {
  return auctionPrice(
    a.strategy === "call" ? OptionKind.Call : OptionKind.Put,
    { strike: BigInt(a.strike), start_rate: BigInt(a.startRate), floor_rate: BigInt(a.floorRate), auction_start: BigInt(a.auctionStart) },
    BigInt(a.auctionSecs),
    BigInt(Math.floor(now)),
  );
}

/** Start and floor prices (raw) of the current price path. */
export function pathEnds(a: AuctionView): { start: bigint; floor: bigint } {
  return { start: priceAt(a, a.auctionStart), floor: priceAt(a, a.auctionStart + a.auctionSecs) };
}

/** USD value of `units` of the vault asset. */
export const usdOf = (a: { asset: string }, units: number, spot: number) => (a.asset === "USDC" ? units : units * spot);

/** The Trade ticket suggests a vault auction only at or below this multiple of the option's value. */
export const GOOD_MULTIPLE = 1.1;

/** A price (raw, vault asset) as a multiple of the vault's on-chain option value; undefined without one. */
export const valueMultiple = (a: AuctionView, price: bigint) => (Number(a.value) > 0 ? Number(price) / Number(a.value) : undefined);

/** "1.1× value", or nothing without a value. */
export const fmtMultiple = (m: number | undefined) => (m === undefined ? "" : `${m.toFixed(m < 10 ? 2 : 0)}× value`);

/** "σ 84%": the annualized volatility the vault measured from the oracle. */
export const fmtVol = (a: AuctionView) => `σ ${(a.volBps / 100).toFixed(0)}%`;

/** "1.30× → 0.60× value over 1 h". */
export const fmtPath = (a: AuctionView) =>
  `${(a.startMultBps / 10_000).toFixed(2)}× → ${(a.floorMultBps / 10_000).toFixed(2)}× value over ${fmtDuration(a.auctionSecs)}`;

/** Seconds until the price reaches the floor (0 once there). */
export const floorIn = (a: AuctionView, now: number) => Math.max(0, a.auctionStart + a.auctionSecs - now);

export const soldShare = (a: AuctionView) => (Number(a.size) > 0 ? Number(a.sold) / Number(a.size) : 0);

/** One line on why sales are paused, or undefined while the auction is selling. */
export function guardNote(a: AuctionView, spot: number, cutoffLabel: string): string | undefined {
  const moved = spot && Number(a.spotRef) ? Math.abs(spot / n7(a.spotRef) - 1) : 0;
  const notes: Record<AuctionGuard, string | undefined> = {
    open: undefined,
    spot_moved: `Spot moved ${(moved * 100).toFixed(1)}% since the auction priced. Restart the auction to buy.`,
    not_otm: "The strike is no longer far enough out of the money. Sales are paused for this round.",
    closed: `Sales closed: under ${cutoffLabel} to expiry.`,
    sold_out: "Sold out. The round settles at expiry.",
    stale: "The oracle price is stale. Sales resume when it updates.",
  };
  return notes[a.guard];
}

/** Short label for a guard, for titles and disabled controls. */
export const guardShort: Record<AuctionGuard, string> = {
  open: "Selling",
  spot_moved: "Auction paused: spot moved",
  not_otm: "Auction paused: strike too close to spot",
  closed: "Sales closed",
  sold_out: "Sold out",
  stale: "Auction paused: stale oracle",
};

export const fmtDuration = (secs: number) => {
  const s = Math.max(0, Math.round(secs));
  if (s >= 86_400) return `${Math.round(s / 3600)}h`;
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  if (s >= 60) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  return `${s}s`;
};
