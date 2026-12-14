import { describe, expect, it } from "vitest";
import { entriesFor, splitPremium, type Fill } from "../src/costbasis.js";

const fill = (id: string, qty: number, price: number, ts: number, account = "A"): Fill => ({
  id,
  account,
  seriesId: 1,
  qty,
  price,
  ts,
  source: "book",
});

describe("cost basis", () => {
  it("averages buys and keeps the entry when selling part", () => {
    const e = entriesFor([fill("a", 10, 1, 1), fill("b", 10, 2, 2), fill("c", -5, 3, 3)], "A")[1];
    expect(e.net).toBe(15);
    expect(e.avgEntry).toBeCloseTo(1.5);
    expect(e.realized).toBeCloseTo(7.5); // (3 − 1.5) × 5
  });

  it("tracks shorts: selling first, buying back lower is a gain", () => {
    const e = entriesFor([fill("a", -4, 2, 1), fill("b", 4, 0.5, 2)], "A")[1];
    expect(e.net).toBe(0);
    expect(e.realized).toBeCloseTo(6); // sold at 2, bought back at 0.5
  });

  it("flips sides at the fill price", () => {
    const e = entriesFor([fill("a", 2, 1, 1), fill("b", -5, 1.2, 2)], "A")[1];
    expect(e.net).toBe(-3);
    expect(e.avgEntry).toBeCloseTo(1.2);
    expect(e.realized).toBeCloseTo(0.4);
  });

  it("ignores other accounts", () => {
    expect(entriesFor([fill("a", 1, 1, 1, "B")], "A")).toEqual({});
  });

  it("splits a multi-leg premium so the legs sum to what was paid", () => {
    const { prices, approx } = splitPremium(3, [1, 1], [1, -1], [5, 2]); // model net 3
    expect(approx).toBe(true);
    expect(prices[0] - prices[1]).toBeCloseTo(3);
    expect(splitPremium(2, [4], [1], [0.6]).prices[0]).toBeCloseTo(0.5);
  });
});
