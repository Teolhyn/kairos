/**
 * Mirror of `contracts/shared/src/math.rs`. The same vectors are tested on
 * both sides (see test/math.test.ts), so UIs preview exactly what the chain
 * will compute, stroop for stroop.
 */
import { BPS, SCALE } from "./units.js";

export enum OptionKind {
  Call = 0,
  Put = 1,
  CallSpread = 2,
  PutSpread = 3,
}

export type Rounding = "down" | "up";

export function mulDiv(a: bigint, b: bigint, d: bigint, rounding: Rounding): bigint {
  if (a < 0n || b < 0n || d <= 0n) throw new RangeError("mulDiv: negative input or zero divisor");
  const p = a * b;
  const q = p / d;
  return rounding === "up" && p % d !== 0n ? q + 1n : q;
}

export function fee(amount: bigint, bps: number): bigint {
  return mulDiv(amount, BigInt(bps), BPS, "up");
}

export function premium(price: bigint, amount: bigint, rounding: Rounding = "up"): bigint {
  return mulDiv(price, amount, SCALE, rounding);
}

export function normalizePrice(price: bigint, decimals: number): bigint {
  if (price <= 0n) throw new RangeError("price must be positive");
  return decimals >= 7 ? price / 10n ** BigInt(decimals - 7) : price * 10n ** BigInt(7 - decimals);
}

export function isSpread(kind: OptionKind): boolean {
  return kind === OptionKind.CallSpread || kind === OptionKind.PutSpread;
}

export function isBullish(kind: OptionKind): boolean {
  return kind === OptionKind.Call || kind === OptionKind.CallSpread;
}

export function validStrikes(kind: OptionKind, strike: bigint, strike2: bigint): boolean {
  if (strike <= 0n) return false;
  return isSpread(kind) ? strike2 > strike : strike2 === 0n;
}

/** Collateral for `amount` options, in the series' collateral token (rounded up). */
export function collateralRequired(kind: OptionKind, strike: bigint, strike2: bigint, amount: bigint): bigint {
  switch (kind) {
    case OptionKind.Call:
      return amount;
    case OptionKind.Put:
      return mulDiv(amount, strike, SCALE, "up");
    default:
      return mulDiv(amount, strike2 - strike, SCALE, "up");
  }
}

const clamp = (v: bigint, lo: bigint, hi: bigint) => (v < lo ? lo : v > hi ? hi : v);

/** Intrinsic value of `amount` options at `spot`, in collateral-token units. */
export function payoff(
  kind: OptionKind,
  strike: bigint,
  strike2: bigint,
  spot: bigint,
  amount: bigint,
  rounding: Rounding = "down",
): bigint {
  if (spot <= 0n || amount < 0n) throw new RangeError("payoff: invalid input");
  const width = strike2 - strike;
  switch (kind) {
    case OptionKind.Call:
      return spot <= strike ? 0n : mulDiv(amount, spot - strike, spot, rounding);
    case OptionKind.Put:
      return mulDiv(amount, strike > spot ? strike - spot : 0n, SCALE, rounding);
    case OptionKind.CallSpread:
      return mulDiv(amount, clamp(spot - strike, 0n, width), SCALE, rounding);
    case OptionKind.PutSpread:
      return mulDiv(amount, clamp(strike2 - spot, 0n, width), SCALE, rounding);
  }
}

/** Payoff of one option in USD at expiry (calls are paid in kind: value = units × spot). */
export function payoffUsd(kind: OptionKind, strike: number, strike2: number, spot: number): number {
  switch (kind) {
    case OptionKind.Call:
      return Math.max(spot - strike, 0);
    case OptionKind.Put:
      return Math.max(strike - spot, 0);
    case OptionKind.CallSpread:
      return Math.min(Math.max(spot - strike, 0), strike2 - strike);
    case OptionKind.PutSpread:
      return Math.min(Math.max(strike2 - spot, 0), strike2 - strike);
  }
}

// ---- vault auctions -------------------------------------------------------------

export const DAY_SECS = 86_400n;

/** Integer square root (floor). */
export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new RangeError("isqrt of a negative number");
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

/** A per-day auction rate in bps scaled to `tte` seconds to expiry: a 7-decimal fraction of collateral. */
export function auctionRate(bps: number, tte: bigint): bigint {
  return mulDiv(BigInt(bps), isqrt((tte * SCALE * SCALE) / DAY_SECS), BPS, "down");
}

/** The rate `elapsed` seconds into an auction: linear from `start` to `floor` over `duration`, then flat. */
export function auctionRateAt(start: bigint, floor: bigint, duration: bigint, elapsed: bigint): bigint {
  if (floor > start || duration <= 0n) throw new RangeError("invalid auction");
  if (elapsed >= duration) return floor;
  return floor + mulDiv(start - floor, duration - elapsed, duration, "down");
}

export interface AuctionRound {
  strike: bigint;
  start_rate: bigint;
  floor_rate: bigint;
  auction_start: bigint;
}

/**
 * Price per option (vault asset) of a vault auction at unix time `now`,
 * exactly as the vault computes it: the collateral behind one option
 * (1 unit for a call, the strike for a put) times the current rate, rounded up.
 */
export function auctionPrice(kind: OptionKind, r: AuctionRound, auctionSecs: bigint, now: bigint): bigint {
  const elapsed = now > r.auction_start ? now - r.auction_start : 0n;
  const rate = auctionRateAt(r.start_rate, r.floor_rate, auctionSecs, elapsed);
  const perOption = kind === OptionKind.Call ? SCALE : r.strike;
  const p = mulDiv(perOption, rate, SCALE, "up");
  return p > 0n ? p : 1n;
}
