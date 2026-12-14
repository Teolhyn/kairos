/** The same vectors as contracts/shared/src/math.rs: the UI must agree with the chain. */
import { describe, expect, it } from "vitest";
import { OptionKind, collateralRequired, fee, mulDiv, normalizePrice, payoff, premium, validStrikes } from "../src/math.js";
import { SCALE } from "../src/units.js";

const ONE = SCALE;
const { Call, Put, CallSpread, PutSpread } = OptionKind;

describe("fixed point", () => {
  it("rounds as requested", () => {
    expect(mulDiv(10n, 10n, 3n, "down")).toBe(33n);
    expect(mulDiv(10n, 10n, 3n, "up")).toBe(34n);
    expect(mulDiv(9n, 10n, 3n, "up")).toBe(30n);
    expect(() => mulDiv(-1n, 1n, 1n, "down")).toThrow();
  });
  it("fees round up", () => {
    expect(fee(1_000_000n, 30)).toBe(3_000n);
    expect(fee(1n, 30)).toBe(1n);
    expect(fee(0n, 30)).toBe(0n);
  });
  it("premium and oracle decimals", () => {
    expect(premium(1_200_000n, 25_000_000n, "down")).toBe(3_000_000n);
    expect(normalizePrice(12_345_678_900_000_000n, 14)).toBe(1_234_567_890n);
    expect(normalizePrice(123n, 2)).toBe(12_300_000n);
  });
  it("validates strikes", () => {
    expect(validStrikes(Call, ONE, 0n)).toBe(true);
    expect(validStrikes(Call, ONE, 2n * ONE)).toBe(false);
    expect(validStrikes(PutSpread, 2n * ONE, ONE)).toBe(false);
    expect(validStrikes(CallSpread, ONE, 2n * ONE)).toBe(true);
  });
});

describe("collateral", () => {
  const k = 100n * ONE;
  it.each([
    [Call, k, 0n, 3n * ONE],
    [Put, k, 0n, 300n * ONE],
    [CallSpread, k, 110n * ONE, 30n * ONE],
    [PutSpread, 90n * ONE, k, 30n * ONE],
  ])("kind %i", (kind, k1, k2, expected) => {
    expect(collateralRequired(kind, k1, k2, 3n * ONE)).toBe(expected);
  });
  it("rounds up", () => expect(collateralRequired(Put, 3n, 0n, 1n)).toBe(1n));
});

describe("payoff", () => {
  const k = 100n * ONE;
  it.each([
    [Call, k, 0n, 125n * ONE, 10n * ONE, 2n * ONE],
    [Call, k, 0n, k, 10n * ONE, 0n],
    [Put, k, 0n, 75n * ONE, 2n * ONE, 50n * ONE],
    [Put, k, 0n, 130n * ONE, 2n * ONE, 0n],
    [CallSpread, k, 120n * ONE, 110n * ONE, ONE, 10n * ONE],
    [CallSpread, k, 120n * ONE, 500n * ONE, ONE, 20n * ONE],
    [PutSpread, 80n * ONE, k, 85n * ONE, ONE, 15n * ONE],
    [PutSpread, 80n * ONE, k, ONE, ONE, 20n * ONE],
  ])("kind %i K=%s/%s S=%s", (kind, k1, k2, spot, amount, expected) => {
    expect(payoff(kind, k1, k2, spot, amount, "down")).toBe(expected);
  });

  it("never exceeds collateral (random sweep)", () => {
    let seed = 0x9e3779b97f4a7c15n;
    const next = (m: bigint) => {
      seed ^= (seed << 13n) & 0xffffffffffffffffn;
      seed ^= seed >> 7n;
      seed ^= (seed << 17n) & 0xffffffffffffffffn;
      return (seed % m) + 1n;
    };
    for (let i = 0; i < 2_000; i++) {
      const k1 = next(1_000_000n) * 1_000n;
      const k2s = k1 + next(1_000_000n) * 1_000n;
      const spot = next(4_000_000n) * 1_000n;
      const amount = next(1_000_000_000_000n);
      for (const kind of [Call, Put, CallSpread, PutSpread]) {
        const k2 = kind >= CallSpread ? k2s : 0n;
        const c = collateralRequired(kind, k1, k2, amount);
        const hold = payoff(kind, k1, k2, spot, amount, "down");
        const owe = payoff(kind, k1, k2, spot, amount, "up");
        expect(hold <= owe && owe <= c).toBe(true);
      }
    }
  });
});
