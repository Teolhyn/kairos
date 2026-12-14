import { describe, expect, it } from "vitest";
import { OptionKind } from "../src/math.js";
import { blackScholes, makeMarket, normCdf, priceSeries, YEAR_SECONDS } from "../src/pricing.js";

describe("Black-Scholes", () => {
  it("normal CDF", () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 7);
    expect(normCdf(1.96)).toBeCloseTo(0.975, 3);
    expect(normCdf(-1.96)).toBeCloseTo(0.025, 3);
  });

  it("satisfies put-call parity (r = 0)", () => {
    for (const [s, k] of [[100, 90], [100, 100], [0.25, 0.3]]) {
      const c = blackScholes(true, s, k, 0.1, 0.6).price;
      const p = blackScholes(false, s, k, 0.1, 0.6).price;
      expect(c - p).toBeCloseTo(s - k, 8);
    }
  });

  it("known value: ATM, 1y, 20% vol", () => {
    expect(blackScholes(true, 100, 100, 1, 0.2).price).toBeCloseTo(7.9656, 3);
  });

  it("expired options are worth intrinsic", () => {
    expect(blackScholes(true, 110, 100, 0, 0.5).price).toBe(10);
    expect(blackScholes(false, 110, 100, 0, 0.5).price).toBe(0);
  });
});

describe("series pricing", () => {
  const week = 7 * 24 * 3600;
  it("spreads are bounded by their width", () => {
    const cs = priceSeries(OptionKind.CallSpread, "BTC", 100_000, 100_000, 110_000, week).price;
    expect(cs).toBeGreaterThan(0);
    expect(cs).toBeLessThan(10_000);
    const ps = priceSeries(OptionKind.PutSpread, "BTC", 100_000, 90_000, 100_000, week).price;
    expect(ps).toBeGreaterThan(0);
    expect(ps).toBeLessThan(10_000);
  });

  it("OTM options lose value as expiry approaches", () => {
    const far = priceSeries(OptionKind.Call, "XLM", 0.25, 0.3, 0, 30 * 24 * 3600).price;
    const near = priceSeries(OptionKind.Call, "XLM", 0.25, 0.3, 0, 24 * 3600).price;
    expect(far).toBeGreaterThan(near);
    expect(YEAR_SECONDS).toBe(31_536_000);
  });

  it("market straddles fair value on the tick grid", () => {
    const { bid, ask } = makeMarket(0.05, 800);
    expect(bid).toBeLessThan(0.05);
    expect(ask).toBeGreaterThan(0.05);
    expect(Math.round(bid / 0.0001) * 0.0001).toBeCloseTo(bid, 10);
  });
});
