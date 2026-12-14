/** Friendly, bigint-based views of on-chain data. */
import type { Series as RawSeries } from "./bindings/core.js";
import { OptionKind } from "./math.js";

export interface Series {
  id: number;
  underlying: string;
  kind: OptionKind;
  strike: bigint;
  strike2: bigint;
  /** Unix seconds. */
  expiry: number;
  collateralToken: string;
}

export function toSeries(s: RawSeries): Series {
  return {
    id: Number(s.id),
    underlying: s.underlying,
    kind: Number(s.kind) as OptionKind,
    strike: BigInt(s.strike),
    strike2: BigInt(s.strike2),
    expiry: Number(s.expiry),
    collateralToken: s.collateral_token,
  };
}

export const KIND_LABEL: Record<OptionKind, string> = {
  [OptionKind.Call]: "Call",
  [OptionKind.Put]: "Put",
  [OptionKind.CallSpread]: "Call spread",
  [OptionKind.PutSpread]: "Put spread",
};

/** e.g. `BTC-27DEC-100000-C` or `BTC-27DEC-100000/110000-CS`. */
export function seriesName(s: Series): string {
  const d = new Date(s.expiry * 1000);
  const day = `${d.getUTCDate()}${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" }).toUpperCase()}`;
  const k = (v: bigint) => (Number(v) / 1e7).toString();
  const strikes = s.strike2 > 0n ? `${k(s.strike)}/${k(s.strike2)}` : k(s.strike);
  const suffix = { 0: "C", 1: "P", 2: "CS", 3: "PS" }[s.kind];
  return `${s.underlying}-${day}-${strikes}-${suffix}`;
}
