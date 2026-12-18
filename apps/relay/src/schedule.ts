/**
 * Which series the keeper lists: pure functions, unit-tested.
 *
 * Expiries: the next two daily expiries (08:00 UTC) plus the next Friday.
 * Strikes: seven per expiry around spot on a "nice" grid (~5% apart), calls
 * and puts at each. Spreads: bull call spreads one and two strikes wide
 * starting from just below the money upwards, and the mirror-image bear put
 * spreads, so a directional view has several ranges to choose from.
 *
 * Vault rounds (`pickSeries`, from the SDK): the soonest expiry the vault accepts, at the
 * strike closest to the money that is still far enough out of it.
 */
import { OptionKind } from "@kairos/sdk";

export const EXPIRY_HOUR_UTC = 8;
const DAY = 86_400;

export interface Spec {
  underlying: string;
  kind: OptionKind;
  strike: bigint;
  strike2: bigint;
  expiry: number;
}

/** Next `count` daily expiries at least `minLead` seconds away, plus the next Friday. */
export function upcomingExpiries(now: number, count = 2, minLead = 2 * 3600): number[] {
  const out = new Set<number>();
  let t = Math.floor(now / DAY) * DAY + EXPIRY_HOUR_UTC * 3600;
  while (out.size < count) {
    if (t - now >= minLead) out.add(t);
    t += DAY;
  }
  let f = Math.floor(now / DAY) * DAY + EXPIRY_HOUR_UTC * 3600;
  while (new Date(f * 1000).getUTCDay() !== 5 || f - now < minLead) f += DAY;
  out.add(f);
  return [...out].sort((a, b) => a - b);
}

/**
 * The 1, 2, 2.5 or 5 × 10^n nearest `x` (by ratio). Rounding up instead would
 * nearly double some steps: XLM's 5% of 0.116 would become 0.01, 8.6% apart.
 */
export function niceStep(x: number): number {
  const p = 10 ** Math.floor(Math.log10(x));
  const steps = [1, 2, 2.5, 5, 10].map((m) => m * p);
  return steps.reduce((best, s) => (Math.abs(Math.log(s / x)) < Math.abs(Math.log(best / x)) ? s : best));
}

const toFixed7 = (x: number) => BigInt(Math.round(x * 1e7));

/** Strike grid around spot, `n` each side, ~5% apart. */
export function strikeLadder(spot: number, n = 3): number[] {
  const step = niceStep(spot * 0.05);
  const atm = Math.round(spot / step) * step;
  const out: number[] = [];
  for (let k = -n; k <= n; k++) {
    const s = +(atm + k * step).toPrecision(12);
    if (s > 0) out.push(s);
  }
  return out;
}

/** Spread widths listed, in strike steps. */
const SPREAD_WIDTHS = [1, 2];

export function specsFor(underlying: string, spot: number, expiries: number[]): Spec[] {
  const ladder = strikeLadder(spot);
  const atm = ladder.reduce((best, k, i) => (Math.abs(k - spot) < Math.abs(ladder[best] - spot) ? i : best), 0);
  const out: Spec[] = [];
  for (const expiry of expiries) {
    for (const k of ladder) {
      out.push({ underlying, kind: OptionKind.Call, strike: toFixed7(k), strike2: 0n, expiry });
      out.push({ underlying, kind: OptionKind.Put, strike: toFixed7(k), strike2: 0n, expiry });
    }
    for (let i = 0; i < ladder.length; i++) {
      for (const w of SPREAD_WIDTHS) {
        const j = i + w;
        if (j >= ladder.length) continue;
        // Bull call spreads pay on a rise: start at most one strike below the money.
        if (i >= atm - 1) out.push({ underlying, kind: OptionKind.CallSpread, strike: toFixed7(ladder[i]), strike2: toFixed7(ladder[j]), expiry });
        // Bear put spreads pay on a fall: end at most one strike above the money.
        if (j <= atm + 1) out.push({ underlying, kind: OptionKind.PutSpread, strike: toFixed7(ladder[i]), strike2: toFixed7(ladder[j]), expiry });
      }
    }
  }
  return out;
}

export function specKey(s: { underlying: string; kind: OptionKind; strike: bigint; strike2: bigint; expiry: number }) {
  return `${s.underlying}:${s.kind}:${s.strike}:${s.strike2}:${s.expiry}`;
}

// Shared with the web app's "Start round" button.
export { pickSeries, type RoundRules } from "@kairos/sdk";
