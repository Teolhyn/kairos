/**
 * Vault rounds: which listed series a round should sell. Used by the vault
 * bot and by the web app's "Start round" button (anyone may start a round).
 */
import { OptionKind } from "./math.js";

/** What a vault round may sell, from its on-chain params. */
export interface RoundRules {
  minOtmBps: number;
  maxOtmBps: number;
  /** Shortest time to expiry at the start: the sale cutoff plus the whole auction. */
  minTte: number;
  maxTte: number;
}

type Listed = { id: number; underlying: string; kind: OptionKind; strike: bigint; strike2: bigint; expiry: number };

/**
 * The series a vault round may sell, best first: inside the OTM band at
 * `spot`, sooner expiries first, then strikes closer to the money. The vault
 * refuses an option worth too little, so `vaultStart` tries them in order. A
 * margin of `slack` (bps of spot, seconds of time) keeps them valid while the
 * transaction lands.
 */
export function roundCandidates<S extends Listed>(
  series: S[],
  underlying: string,
  kind: OptionKind.Call | OptionKind.Put,
  spot: number,
  rules: RoundRules,
  now: number,
  slack = { bps: 25, secs: 300 },
): S[] {
  const lo = (rules.minOtmBps + slack.bps) / 10_000;
  const hi = (rules.maxOtmBps - slack.bps) / 10_000;
  const otm = (s: S) => (kind === OptionKind.Call ? Number(s.strike) / 1e7 / spot - 1 : 1 - Number(s.strike) / 1e7 / spot);
  const ok = series.filter(
    (s) =>
      s.underlying === underlying &&
      s.kind === kind &&
      s.strike2 === 0n &&
      s.expiry - now >= rules.minTte + slack.secs &&
      s.expiry - now <= rules.maxTte - slack.secs &&
      otm(s) >= lo &&
      otm(s) <= hi,
  );
  return ok.sort((a, b) => a.expiry - b.expiry || otm(a) - otm(b));
}
