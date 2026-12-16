/**
 * Average-cost accounting for option positions, built from confirmed fills.
 *
 * A position is the signed net quantity of one series (longs minus shorts).
 * Buying adds, selling subtracts. While a fill grows the position, the entry
 * price becomes the size-weighted average; when it shrinks the position, the
 * difference against the entry is realized and the entry stays. A fill that
 * flips the sign closes the old side and opens the new side at the fill price.
 *
 * Closing (burning a long against a short) and settlement do not change the
 * net, so they never touch the entry price. Fees are not included.
 */

export interface Fill {
  /** Unique id (event id + leg index) so replays are idempotent. */
  id: string;
  account: string;
  seriesId: number;
  /** Signed quantity in options: + bought, − sold. */
  qty: number;
  /** USDC per option. */
  price: number;
  /** Unix seconds. */
  ts: number;
  source: "book" | "rfq" | "vault";
  /** True when a multi-leg premium had to be split by model value. */
  approx?: boolean;
}

export interface Entry {
  seriesId: number;
  /** Signed net quantity from recorded fills. */
  net: number;
  /** Average entry price of the current net position (USDC per option). */
  avgEntry: number;
  /** P&L already locked in by reducing the position (USDC). */
  realized: number;
  fills: number;
  approx: boolean;
}

const EPS = 1e-9;

export function applyFill(e: Entry, qty: number, price: number): Entry {
  const next = { ...e, fills: e.fills + 1 };
  if (Math.abs(e.net) < EPS || Math.sign(qty) === Math.sign(e.net)) {
    const size = Math.abs(e.net) + Math.abs(qty);
    next.avgEntry = (e.avgEntry * Math.abs(e.net) + price * Math.abs(qty)) / size;
    next.net = e.net + qty;
    return next;
  }
  // Reducing (and possibly flipping) the position.
  const closing = Math.min(Math.abs(qty), Math.abs(e.net));
  next.realized = e.realized + (price - e.avgEntry) * closing * Math.sign(e.net);
  next.net = e.net + qty;
  if (Math.abs(next.net) < EPS) {
    next.net = 0;
    next.avgEntry = 0;
  } else if (Math.sign(next.net) !== Math.sign(e.net)) {
    next.avgEntry = price; // flipped: the remainder opened at this fill
  }
  return next;
}

/** Entries per series for one account, from its fills in time order. */
export function entriesFor(fills: Fill[], account: string): Record<number, Entry> {
  const out: Record<number, Entry> = {};
  const mine = fills.filter((f) => f.account === account).sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
  for (const f of mine) {
    const cur = out[f.seriesId] ?? { seriesId: f.seriesId, net: 0, avgEntry: 0, realized: 0, fills: 0, approx: false };
    out[f.seriesId] = { ...applyFill(cur, f.qty, f.price), approx: cur.approx || !!f.approx };
  }
  return out;
}

/**
 * Splits a multi-leg RFQ premium into per-leg prices. One leg: exact.
 * Several legs: proportional to model fair value, so the legs sum to the
 * premium actually paid. `dirs` is +1 where the account buys, −1 where it sells.
 */
export function splitPremium(premium: number, amounts: number[], dirs: number[], fair: number[]): { prices: number[]; approx: boolean } {
  if (amounts.length === 1) return { prices: [Math.abs(premium) / amounts[0]], approx: false };
  const modelNet = amounts.reduce((acc, a, i) => acc + dirs[i] * fair[i] * a, 0);
  if (Math.abs(modelNet) < EPS) return { prices: fair, approx: true };
  const k = premium / modelNet;
  return { prices: fair.map((f) => Math.max(0, f * k)), approx: true };
}
