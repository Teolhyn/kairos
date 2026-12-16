/**
 * Keeper: lists strike ladders, fixes settlement prices after expiry,
 * clears expired books, and settles and rolls the vaults. Everything it does
 * is permissionless or bounded on-chain (vault guards), so a misbehaving
 * keeper can stall the venue but not steal from it.
 */
import { OptionKind, OracleClient, invokeWithAuth, quoteFromJson, toNumber, type Series } from "@kairos/sdk";
import { deployment, keeper, keeperLock, keys, log, reader, server } from "./env.js";
import { getSeries, refreshSeries, spotOf } from "./market.js";
import { vaultBid } from "./maker.js";
import { specKey, specsFor, upcomingExpiries } from "./schedule.js";

const BPS = 10_000n;

/** Lists any missing series for the upcoming expiries. */
export async function listLadders() {
  await keeperLock.run(async () => {
    const now = Math.floor(Date.now() / 1000);
    const known = new Set(getSeries().map(specKey));
    const expiries = upcomingExpiries(now);
    for (const u of deployment.underlyings) {
      const spot = spotOf(u);
      if (!spot) continue;
      const missing = specsFor(u, spot, expiries).filter((s) => !known.has(specKey(s)));
      for (let i = 0; i < missing.length; i += 25) {
        const batch = missing.slice(i, i + 25).map((s) => ({
          underlying: s.underlying,
          kind: s.kind,
          strike: s.strike,
          strike2: s.strike2,
          expiry: BigInt(s.expiry),
        }));
        try {
          await keeper.send(keeper.core.create_series_batch({ caller: keys.keeper.publicKey(), specs: batch }), "core");
          log("keeper", `listed ${batch.length} ${u} series`);
        } catch (e) {
          log("keeper", `listing ${u} failed: ${(e as Error).message}`);
        }
      }
    }
  });
  await refreshSeries();
}

/** Fixes prices for expired series and clears their books. */
export async function settleExpired() {
  await keeperLock.run(async () => {
    const now = Math.floor(Date.now() / 1000);
    // Reflector writes the expiry bucket a little after it closes.
    const due = getSeries().filter((s) => s.expiry + 90 <= now && s.expiry > now - 20 * 3600);
    for (const s of due) {
      const st = await reader.settlement(s.id).catch(() => null);
      if (st) continue;
      try {
        await keeper.settleSeries(s.id);
        log("keeper", `settled series ${s.id}`);
        const top = await reader.depth(s.id, 0, 1).catch(() => []);
        const asks = await reader.depth(s.id, 1, 1).catch(() => []);
        if (top.length + asks.length > 0) {
          await keeper.send(keeper.book.purge_expired({ series_id: s.id, max: 100 }), "orderbook");
        }
      } catch (e) {
        log("keeper", `settle ${s.id} failed: ${(e as Error).message}`);
      }
    }
  });
}

/** Picks the round's series: soonest valid expiry, closest strike that is OTM enough. */
function pickSeries(underlying: string, kind: OptionKind, minOtmBps: number, minTte: number, maxTte: number): Series | undefined {
  const now = Math.floor(Date.now() / 1000);
  const spot = spotOf(underlying);
  const candidates = getSeries().filter(
    (s) =>
      s.underlying === underlying &&
      s.kind === kind &&
      s.expiry - now >= minTte + 300 &&
      s.expiry - now <= maxTte &&
      (kind === OptionKind.Call
        ? toNumber(s.strike) >= spot * (1 + minOtmBps / 10_000)
        : toNumber(s.strike) <= spot * (1 - minOtmBps / 10_000)),
  );
  if (candidates.length === 0) return undefined;
  const expiry = Math.min(...candidates.map((s) => s.expiry));
  const same = candidates.filter((s) => s.expiry === expiry);
  same.sort((a, b) => (kind === OptionKind.Call ? Number(a.strike - b.strike) : Number(b.strike - a.strike)));
  return same[0];
}

/** Settles finished rounds and opens new ones. */
export async function runVaults() {
  for (const v of deployment.vaults) {
    await keeperLock.run(async () => {
      try {
        const info = await reader.vaultInfo(v.id);
        const now = Math.floor(Date.now() / 1000);
        if (info.round_active) {
          const round = await reader.vaultRound(v.id);
          if (round && Number(round.expiry) + 90 <= now) {
            const r = await keeper.send(keeper.vault(v.id).settle_round(), "vault");
            log("keeper", `${v.name}: round ${r.index} settled, loss ${toNumber(BigInt(r.loss))}`);
          }
          return;
        }
        const assets = BigInt(info.total_assets);
        if (assets <= 0n) return;
        const p = info.params;
        const kind = v.strategy === "call" ? OptionKind.Call : OptionKind.Put;
        const s = pickSeries(v.underlying, kind, Number(p.min_otm_bps), Number(p.min_expiry_secs), Number(p.max_expiry_secs));
        if (!s) return;
        const amount = kind === OptionKind.Call ? assets : (assets * 10_000_000n) / s.strike;
        const collateral = kind === OptionKind.Call ? amount : (amount * s.strike + 9_999_999n) / 10_000_000n;
        const minPremium = (collateral * BigInt(p.min_premium_bps) + BPS - 1n) / BPS;
        const q = vaultBid(s, amount, v.strategy === "call" ? "underlying" : "usdc", v.id, minPremium);
        const spec = keeper.vault(v.id).spec;
        const args = spec.funcArgsToScVals("roll", { series_id: s.id, quote: quoteFromJson(q) });
        await invokeWithAuth({
          server,
          networkPassphrase: deployment.networkPassphrase,
          source: keys.keeper,
          contractId: v.id,
          method: "roll",
          args,
          authSigners: [keys.maker],
          contract: "vault",
        });
        log("keeper", `${v.name}: rolled into series ${s.id}, premium ${toNumber(-BigInt(q.premium))}`);
      } catch (e) {
        log("keeper", `${v.name} failed: ${(e as Error).message}`);
      }
    });
  }
}

/** Mock-oracle deployments only: keeps prices fresh with a gentle random walk. */
const walk: Record<string, number> = {};
export async function pushMockPrices() {
  if (deployment.oracle.kind !== "mock") return;
  const seed: Record<string, number> = { XLM: 0.25, BTC: 100_000, ETH: 3_500, SOL: 150, XRP: 2 };
  const oracle = new OracleClient(keeper.opts(deployment.oracle.address));
  await keeperLock.run(async () => {
    const ts = Math.floor(Date.now() / 1000) - 2;
    for (const u of deployment.underlyings) {
      walk[u] = (walk[u] ?? spotOf(u) ?? seed[u]) * Math.exp((Math.random() - 0.5) * 0.004);
      const price = BigInt(Math.round(walk[u] * 1e7)) * 10_000_000n;
      await invokeWithAuth({
        server,
        networkPassphrase: deployment.networkPassphrase,
        source: keys.keeper,
        contractId: deployment.oracle.address,
        method: "set_price",
        args: oracle.spec.funcArgsToScVals("set_price", {
          asset: { tag: "Other", values: [u] },
          price,
          timestamp: BigInt(ts),
        }),
      }).catch((e) => log("oracle", `push ${u} failed: ${(e as Error).message}`));
    }
  });
}
