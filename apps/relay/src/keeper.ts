/**
 * Keeper: lists strike ladders, fixes settlement prices after expiry and
 * clears expired books. Vaults need no keeper: they auction their own rounds
 * (see vault-bot.ts for the bot that starts, backstops and settles them).
 */
import { OracleClient, invokeWithAuth } from "@kairos/sdk";
import { deployment, keeper, keeperLock, keys, log, reader, server } from "./env.js";
import { getSeries, refreshSeries, spotOf } from "./market.js";
import { specKey, specsFor, upcomingExpiries } from "./schedule.js";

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
