import { describe, expect, it } from "vitest";
import { rfqMarket } from "../src/fair.js";

describe("RFQ price", () => {
  it("stays 2% from fair for options far below the book's 0.0001 tick", () => {
    // XLM 0.115/0.125 call spread: on the book's tick this was 0.0003.
    for (const fair of [0.000174375, 0.0000169, 0.0011, 3.29, 131.3]) {
      const { bid, ask } = rfqMarket(fair);
      expect(Math.abs(ask - fair * 1.02)).toBeLessThanOrEqual(1e-7);
      expect(Math.abs(bid - fair * 0.98)).toBeLessThanOrEqual(1e-7);
    }
  });

  it("never sells for free", () => {
    expect(rfqMarket(0).ask).toBeGreaterThan(0);
    expect(rfqMarket(0).bid).toBe(0);
  });
});
