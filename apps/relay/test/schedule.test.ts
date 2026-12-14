import { OptionKind } from "@kairos/sdk";
import { describe, expect, it } from "vitest";
import { niceStep, specsFor, strikeLadder, upcomingExpiries } from "../src/schedule.js";

describe("schedule", () => {
  it("lists two dailies and the next Friday at 08:00 UTC", () => {
    const now = Date.UTC(2026, 11, 14, 12) / 1000; // Monday 12:00
    const ex = upcomingExpiries(now).map((t) => new Date(t * 1000).toISOString());
    expect(ex).toEqual(["2026-12-15T08:00:00.000Z", "2026-12-16T08:00:00.000Z", "2026-12-18T08:00:00.000Z"]);
  });

  it("skips an expiry that is too close", () => {
    const now = Date.UTC(2026, 11, 15, 7) / 1000; // 1h before 08:00
    expect(new Date(upcomingExpiries(now)[0] * 1000).getUTCDate()).toBe(16);
  });

  it("uses nice strike grids", () => {
    expect(niceStep(2344)).toBe(2500);
    expect(niceStep(0.006)).toBe(0.01);
    expect(niceStep(72.7)).toBe(100);
    expect(strikeLadder(46_884)).toEqual([42_500, 45_000, 47_500, 50_000, 52_500]);
    expect(strikeLadder(0.1217)).toEqual([0.1, 0.11, 0.12, 0.13, 0.14]);
  });

  it("builds calls, puts and two spreads per expiry", () => {
    const specs = specsFor("BTC", 46_884, [1, 2]);
    expect(specs).toHaveLength(24);
    const cs = specs.find((s) => s.kind === OptionKind.CallSpread)!;
    expect([cs.strike, cs.strike2]).toEqual([475_000_000_000n, 525_000_000_000n]);
  });
});
