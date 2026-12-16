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
    expect(strikeLadder(46_884)).toEqual([40_000, 42_500, 45_000, 47_500, 50_000, 52_500, 55_000]);
    expect(strikeLadder(0.1217)).toEqual([0.09, 0.1, 0.11, 0.12, 0.13, 0.14, 0.15]);
    expect(strikeLadder(55.64, 1)).toEqual([50, 55, 60]);
  });

  it("builds calls, puts and a range of spreads per expiry", () => {
    const specs = specsFor("BTC", 46_884, [1, 2]);
    const one = specs.filter((s) => s.expiry === 1);
    const pair = (s: { strike: bigint; strike2: bigint }) => [Number(s.strike) / 1e7, Number(s.strike2) / 1e7];
    expect(one.filter((s) => s.kind === OptionKind.Call)).toHaveLength(7);
    expect(one.filter((s) => s.kind === OptionKind.Put)).toHaveLength(7);
    // ATM is 47,500: bull spreads start from 45,000 up, bear spreads end at 50,000 or below.
    expect(one.filter((s) => s.kind === OptionKind.CallSpread).map(pair)).toEqual([
      [45_000, 47_500], [45_000, 50_000], [47_500, 50_000], [47_500, 52_500], [50_000, 52_500], [50_000, 55_000], [52_500, 55_000],
    ]);
    expect(one.filter((s) => s.kind === OptionKind.PutSpread).map(pair)).toEqual([
      [40_000, 42_500], [40_000, 45_000], [42_500, 45_000], [42_500, 47_500], [45_000, 47_500], [45_000, 50_000], [47_500, 50_000],
    ]);
    expect(specs).toHaveLength(2 * 28);
  });
});
