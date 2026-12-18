import { OptionKind } from "@kairos/sdk";
import { describe, expect, it } from "vitest";
import { niceStep, roundCandidates, specsFor, strikeLadder, upcomingExpiries } from "../src/schedule.js";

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
    expect(niceStep(0.006)).toBe(0.005);
    expect(niceStep(72.7)).toBe(100);
    expect(strikeLadder(46_884)).toEqual([40_000, 42_500, 45_000, 47_500, 50_000, 52_500, 55_000]);
    // XLM: 5% of spot is 0.006, so strikes go 0.005 apart, not 0.01.
    expect(strikeLadder(0.1217)).toEqual([0.105, 0.11, 0.115, 0.12, 0.125, 0.13, 0.135]);
    expect(strikeLadder(55.64, 1)).toEqual([52.5, 55, 57.5]);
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

describe("roundCandidates", () => {
  const now = 1_000_000;
  const day = 86_400;
  const mk = (id: number, kind: OptionKind, strike: number, expiry: number, strike2 = 0) => ({
    id,
    underlying: "XLM",
    kind,
    strike: BigInt(Math.round(strike * 1e7)),
    strike2: BigInt(Math.round(strike2 * 1e7)),
    expiry,
  });
  const rules = { minOtmBps: 300, maxOtmBps: 1_500, minTte: 3_600 + 1_800, maxTte: 8 * day };
  const series = [
    mk(1, OptionKind.Call, 0.26, now + day), // 4% OTM
    mk(2, OptionKind.Call, 0.27, now + day), // 8%
    mk(3, OptionKind.Call, 0.3, now + day), // 20%: outside the band
    mk(4, OptionKind.Call, 0.255, now + 2 * day), // 2%: too close
    mk(5, OptionKind.Call, 0.26, now + 3_000), // too soon
    mk(6, OptionKind.Put, 0.24, now + day), // 4%
    mk(7, OptionKind.CallSpread, 0.26, now + day, 0.27),
    mk(8, OptionKind.Call, 0.262, now + 2 * day),
  ];
  const ids = (underlying: string, kind: OptionKind.Call | OptionKind.Put, spot: number) =>
    roundCandidates(series, underlying, kind, spot, rules, now).map((s) => s.id);
  it("orders sooner expiries first, then strikes closer to the money", () => {
    expect(ids("XLM", OptionKind.Call, 0.25)).toEqual([1, 2, 8]);
    expect(ids("XLM", OptionKind.Put, 0.25)).toEqual([6]);
  });
  it("respects the band and the time window", () => {
    // Spot 0.2535: series 1 is only 2.6% OTM.
    expect(ids("XLM", OptionKind.Call, 0.2535)).toEqual([2, 8]);
    expect(ids("XLM", OptionKind.Call, 0.1)).toEqual([]);
    expect(ids("ETH", OptionKind.Call, 0.25)).toEqual([]);
  });
});
