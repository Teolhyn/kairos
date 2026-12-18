/**
 * Kairos relay: the off-chain half of the venue.
 *
 *   GET  /health            liveness + last snapshot time
 *   GET  /markets           series, spots, top of book, fair value, Greeks
 *   GET  /vaults            vault state, live round, its auction and sales, history
 *   POST /rfq/quote         firm quote for 1–4 legs
 *   POST /rfq/sign          maker signs the taker's simulated fill
 *   POST /faucet            test USDC and underlyings
 *   POST /sponsor           submits a smart wallet's signed call and pays the fee
 *   GET  /wallets/api/lookup/:credentialId  the wallet a passkey created
 *   GET  /entries/:address  average entry price and realized P&L per series
 *
 * Background loops: snapshot (20s), fill indexer (15s), keeper (60s), book quoting (60s).
 * Vault rounds are not run here: they auction themselves (see vault-bot.ts).
 */
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { PORT, deployment, log, reader, sleep } from "./env.js";
import { FaucetError, drip } from "./faucet.js";
import { entries, indexFills, salesOf } from "./indexer.js";
import { listLadders, pushMockPrices, settleExpired } from "./keeper.js";
import { QuoteError, collectExpired, drainRetiredBooks, quote, quoteBook, sign } from "./maker.js";
import { getSnapshot, readAuctions, refreshSeries, refreshSnapshot } from "./market.js";
import { sponsor } from "./sponsor.js";
import { lookup } from "./wallets.js";
import { SponsorError } from "./sponsor-policy.js";

const app = new Hono();
app.use("*", cors());

app.get("/health", (c) => c.json({ ok: true, updatedAt: getSnapshot().updatedAt, network: deployment.network }));
app.get("/markets", (c) => c.json(getSnapshot()));

app.get("/vaults", async (c) => {
  const auctions = await readAuctions();
  const out = await Promise.all(
    deployment.vaults.map(async (v) => {
      const [info, round, history] = await Promise.all([
        reader.vaultInfo(v.id),
        reader.vaultRound(v.id),
        reader.vaultHistory(v.id),
      ]);
      const auction = auctions.find((a) => a.vaultId === v.id) ?? null;
      const sales = round ? salesOf(v.id, round.index) : [];
      return { ...v, info, round, history, auction, sales };
    }),
  );
  return c.json(out, 200, { "cache-control": "max-age=10" });
});

app.post("/rfq/quote", async (c) => {
  try {
    return c.json(await quote(await c.req.json()));
  } catch (e) {
    log("rfq", `quote failed: ${(e as Error).message}`);
    return c.json({ error: (e as Error).message }, e instanceof QuoteError ? 400 : 500);
  }
});

app.post("/rfq/sign", async (c) => {
  try {
    const { quoteId, tx } = await c.req.json<{ quoteId: string; tx: string }>();
    return c.json({ tx: await sign(quoteId, tx) });
  } catch (e) {
    log("rfq", `sign failed: ${(e as Error).message}`);
    return c.json({ error: (e as Error).message }, e instanceof QuoteError ? 400 : 500);
  }
});

app.get("/entries/:address", (c) => {
  try {
    return c.json(entries(c.req.param("address")));
  } catch {
    return c.json({ error: "invalid address" }, 400);
  }
});

app.post("/faucet", async (c) => {
  try {
    const { address } = await c.req.json<{ address: string }>();
    return c.json(await drip(address));
  } catch (e) {
    if (e instanceof FaucetError) return c.json({ error: e.message, missing: e.missing }, e.status);
    return c.json({ error: (e as Error).message }, 500);
  }
});

// The smart-account relayer protocol: `{ success, data }` or `{ success: false, error }`.
app.post("/sponsor", async (c) => {
  try {
    const data = await sponsor(await c.req.json().catch(() => undefined));
    return c.json({ success: true, data: { ...data, status: "confirmed" } });
  } catch (e) {
    const status = e instanceof SponsorError ? e.status : 500;
    if (status === 500) log("sponsor", (e as Error).message);
    return c.json({ success: false, error: (e as Error).message }, status);
  }
});

// Lets a passkey find its wallet from any device (see wallets.ts).
app.get("/wallets/api/lookup/:credentialId", async (c) => {
  const id = c.req.param("credentialId").toLowerCase();
  if (!/^([0-9a-f]{2}){1,1024}$/.test(id)) return c.json({ error: "credential id must be hex" }, 400);
  return c.json(await lookup(id));
});

// Hono serializes bigints poorly; the SDK types carry them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(BigInt.prototype as any).toJSON = function () {
  return this.toString();
};

// BIND=127.0.0.1 keeps the relay private behind a reverse proxy (see scripts/server).
const hostname = process.env.BIND;
serve({ fetch: app.fetch, port: PORT, hostname }, () => log("relay", `listening on ${hostname ?? ""}:${PORT} (${deployment.network})`));

async function loop(name: string, everyMs: number, fn: () => Promise<unknown>) {
  for (;;) {
    try {
      await fn();
    } catch (e) {
      log(name, (e as Error).message);
    }
    await sleep(everyMs);
  }
}

const disabled = new Set((process.env.DISABLE ?? "").split(",").filter(Boolean));
await refreshSeries().catch((e) => log("market", e.message));
await refreshSnapshot().catch((e) => log("market", e.message));
log("market", `${getSnapshot().series.length} series, spots ${JSON.stringify(getSnapshot().spots)}`);

void loop("market", 20_000, refreshSnapshot);
void loop("indexer", 15_000, indexFills);
if (!disabled.has("keeper")) {
  void loop("keeper", 60_000, async () => {
    await pushMockPrices();
    await listLadders();
    await settleExpired();
  });
}
if (!disabled.has("maker")) {
  await drainRetiredBooks().catch((e) => log("maker", `draining retired books failed: ${e.message}`));
  void loop("maker", 60_000, async () => {
    await quoteBook();
    await collectExpired();
  });
}
