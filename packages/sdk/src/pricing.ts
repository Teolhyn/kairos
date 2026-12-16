/**
 * Black-Scholes pricing (r = 0, crypto convention) and a simple volatility
 * smile. Used by the market-maker bot to quote and by the UI to show fair
 * value and Greeks. Off-chain only: the contracts never price options.
 */
import { OptionKind } from "./math.js";

export const YEAR_SECONDS = 365 * 24 * 3600;

/** Abramowitz–Stegun normal CDF (|error| < 7.5e-8). */
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp((-x * x) / 2);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - p : p;
}

export function normPdf(x: number): number {
  return 0.3989422804014327 * Math.exp((-x * x) / 2);
}

export interface Greeks {
  price: number;
  delta: number;
  gamma: number;
  /** Per 1 vol point (0.01). */
  vega: number;
  /** Per day. */
  theta: number;
}

/** Vanilla European call or put. `t` in years. */
export function blackScholes(call: boolean, spot: number, strike: number, t: number, vol: number): Greeks {
  if (t <= 0 || vol <= 0) {
    const intrinsic = Math.max(call ? spot - strike : strike - spot, 0);
    const itm = call ? spot > strike : spot < strike;
    return { price: intrinsic, delta: itm ? (call ? 1 : -1) : 0, gamma: 0, vega: 0, theta: 0 };
  }
  const sq = vol * Math.sqrt(t);
  const d1 = (Math.log(spot / strike) + 0.5 * vol * vol * t) / sq;
  const d2 = d1 - sq;
  const price = call ? spot * normCdf(d1) - strike * normCdf(d2) : strike * normCdf(-d2) - spot * normCdf(-d1);
  return {
    price,
    delta: call ? normCdf(d1) : normCdf(d1) - 1,
    gamma: normPdf(d1) / (spot * sq),
    vega: (spot * normPdf(d1) * Math.sqrt(t)) / 100,
    theta: -(spot * normPdf(d1) * vol) / (2 * Math.sqrt(t)) / 365,
  };
}

/** Base annualized vols used by the demo market maker. */
export const BASE_VOL: Record<string, number> = { XLM: 0.8, BTC: 0.5, ETH: 0.65, SOL: 0.75, XRP: 0.85 };

/** A symmetric smile: vol rises with |ln(K/S)|, puts a bit richer (skew). */
export function smileVol(underlying: string, spot: number, strike: number): number {
  const base = BASE_VOL[underlying] ?? 0.7;
  const m = Math.log(strike / spot);
  return base * (1 + 0.9 * Math.abs(m) + (m < 0 ? 0.25 * -m : 0));
}

/** Fair value and Greeks of any Kairos series, per option, in USD. */
export function priceSeries(
  kind: OptionKind,
  underlying: string,
  spot: number,
  strike: number,
  strike2: number,
  secondsToExpiry: number,
): Greeks {
  const t = Math.max(secondsToExpiry, 0) / YEAR_SECONDS;
  const leg = (call: boolean, k: number) => blackScholes(call, spot, k, t, smileVol(underlying, spot, k));
  const diff = (a: Greeks, b: Greeks): Greeks => ({
    price: a.price - b.price,
    delta: a.delta - b.delta,
    gamma: a.gamma - b.gamma,
    vega: a.vega - b.vega,
    theta: a.theta - b.theta,
  });
  switch (kind) {
    case OptionKind.Call:
      return leg(true, strike);
    case OptionKind.Put:
      return leg(false, strike);
    case OptionKind.CallSpread:
      return diff(leg(true, strike), leg(true, strike2));
    case OptionKind.PutSpread:
      return diff(leg(false, strike2), leg(false, strike));
  }
}

/** Two-sided quote around fair value: `spreadBps` wide in total, with a floor. */
export function makeMarket(fair: number, spreadBps = 800, minTick = 0.0001): { bid: number; ask: number } {
  const half = Math.max((fair * spreadBps) / 20_000, minTick);
  const round = (x: number) => Math.round(x / minTick) * minTick;
  return { bid: Math.max(round(fair - half), 0), ask: Math.max(round(fair + half), minTick) };
}
