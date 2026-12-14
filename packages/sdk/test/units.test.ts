import { describe, expect, it } from "vitest";
import { quoteFromJson, quoteToJson } from "../src/rfq.js";
import { seriesName } from "../src/types.js";
import { OptionKind } from "../src/math.js";
import { fromUnits, toUnits } from "../src/units.js";

describe("units", () => {
  it("parses and formats 7-decimal amounts", () => {
    expect(toUnits("1")).toBe(10_000_000n);
    expect(toUnits("0.1234567891")).toBe(1_234_567n);
    expect(toUnits("-2.5")).toBe(-25_000_000n);
    expect(toUnits(0.25)).toBe(2_500_000n);
    expect(fromUnits(12_345_000n)).toBe("1.2345");
    expect(fromUnits(-25_000_000n)).toBe("-2.5");
    expect(fromUnits(1n, 2)).toBe("0");
    expect(() => toUnits("abc")).toThrow();
  });
});

describe("rfq wire format", () => {
  it("round-trips quotes through JSON", () => {
    const json = {
      id: "42",
      maker: "GMAKER",
      legs: [{ series_id: 3, amount: "10000000", taker_buys: true, open: true }],
      premium_token: "CUSDC",
      premium: "-5000000",
      valid_until: 1_700_000_000,
    };
    const raw = quoteFromJson(json);
    expect(raw.premium).toBe(-5_000_000n);
    expect(quoteToJson(raw)).toEqual({ ...json, taker: undefined });
  });
});

describe("series names", () => {
  it("formats like an exchange ticker", () => {
    const s = {
      id: 1,
      underlying: "BTC",
      kind: OptionKind.CallSpread,
      strike: 100_000n * 10_000_000n,
      strike2: 110_000n * 10_000_000n,
      expiry: Date.UTC(2026, 11, 25, 8) / 1000,
      collateralToken: "C",
    };
    expect(seriesName(s)).toBe("BTC-25DEC-100000/110000-CS");
  });
});
