/**
 * Standalone Kairos market maker: `pnpm maker`.
 *
 *   pnpm maker                       quote until Ctrl-C (then cancel all orders)
 *   pnpm maker --config other.json   use another config file
 *   pnpm maker --cancel-all          cancel every open order of the account and exit
 *
 * Quotes the order book from your own account. It needs one config file
 * (maker.config.json, created with defaults on first run) and a key; on
 * testnet it creates and funds the key itself. It uses no relay, keeper or
 * admin keys: it reads prices and series straight from the chain.
 *
 * See docs/MARKET-MAKING.md.
 */
import { BASE_VOL, KairosClient, keypairSigner, toNumber, type Series } from "@kairos/sdk";
import { balance, loadConfig, loadDeployment, loadKey, setupAccount, sleep } from "./account-setup.js";
import { BookQuoter, DEFAULT_QUOTER, ORDER_BUDGET, type QuoterConfig } from "./book-quoter.js";
import { fairValue } from "./fair.js";

export interface MakerConfig {
  /** Deployment to trade on: `deployments/<network>.json`, or a path to such a file. */
  network: string;
  /** Environment variable holding the account's secret key (S…). */
  secretEnv: string;
  /** File holding the secret when the variable is unset; created on testnet. Relative to this config. */
  keyFile: string;
  underlyings: string[];
  /** Resting size per quote, in options. */
  size: Record<string, number>;
  /** Nearest expiries to quote. */
  expiries: number;
  /** Series per underlying, closest to the money first (capped by the book's 50 open orders per account). */
  seriesPerUnderlying: number;
  /** Full bid-ask spread around fair value, in basis points. */
  spreadBps: number;
  /** Extra width for in-the-money options: each side covers this fractional spot move. */
  spotMove: number;
  /** Annualized base volatility per underlying, overriding the SDK defaults. */
  volatility: Record<string, number>;
  /** Seconds between quoting passes. */
  intervalSec: number;
  /** Cancel all open orders on Ctrl-C. */
  cancelOnExit: boolean;
  /** Testnet only: create, fund, trustline and faucet the account when needed. */
  autoSetup: boolean;
}

const DEFAULTS: MakerConfig = {
  network: "testnet",
  secretEnv: "KAIROS_MAKER_SECRET",
  keyFile: ".kairos-maker-key",
  underlyings: ["XLM", "ETH"],
  size: { XLM: 500, BTC: 0.05, ETH: 0.5, SOL: 10, XRP: 500 },
  expiries: 2,
  seriesPerUnderlying: 12,
  spreadBps: 1_200,
  spotMove: 0.005,
  volatility: {},
  intervalSec: 60,
  cancelOnExit: true,
  autoSetup: true,
};

const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), "[maker]", ...a);

async function main() {
  const { cfg, path } = loadConfig(DEFAULTS, "maker.config.json", log);
  const d = loadDeployment(cfg.network);
  const testnet = d.network.startsWith("testnet");
  const kp = loadKey(cfg.secretEnv, cfg.keyFile, path, testnet, log);
  const client = new KairosClient(d, keypairSigner(kp, d.networkPassphrase));
  const address = kp.publicKey();
  log(`${d.network}: quoting ${cfg.underlyings.join(", ")} from ${address}`);

  const unknown = cfg.underlyings.filter((u) => !d.underlyings.includes(u));
  if (unknown.length) throw new Error(`not listed on ${d.network}: ${unknown.join(", ")} (listed: ${d.underlyings.join(", ")})`);
  Object.assign(BASE_VOL, cfg.volatility);
  if (cfg.autoSetup && testnet) await setupAccount(client, d, address, log);
  for (const a of ["USDC", ...cfg.underlyings]) {
    const asset = d.assets[a];
    if (asset) log(`balance ${a}: ${(await balance(client, asset.contract, address)).toLocaleString()}`);
  }

  // Market data straight from the chain: series every minute, spots every 20s.
  let series: Series[] = [];
  const spots: Record<string, number> = {};
  const refreshSeries = async () => {
    series = await client.listSeries();
  };
  const refreshSpots = async () => {
    for (const u of cfg.underlyings) spots[u] = toNumber(await client.spot(u));
  };
  await refreshSeries();
  await refreshSpots();
  setInterval(() => refreshSeries().catch((e) => log(`series refresh failed: ${e.message}`)), 60_000);
  setInterval(() => refreshSpots().catch((e) => log(`spot refresh failed: ${e.message}`)), 20_000);

  const qcfg: QuoterConfig = {
    ...DEFAULT_QUOTER,
    underlyings: cfg.underlyings,
    size: cfg.size,
    expiries: cfg.expiries,
    seriesPerUnderlying: cfg.seriesPerUnderlying,
    spreadBps: cfg.spreadBps,
    spotMove: cfg.spotMove,
  };
  const q = new BookQuoter("maker", client, address, qcfg, { series: () => series, spot: (u) => spots[u], fair: fairValue }, (m) => log(m));
  if (process.argv.includes("--cancel-all")) {
    log(`cancelled ${await q.cancelAll()} order(s)`);
    process.exit(0);
  }
  if (q.perUnderlying < cfg.seriesPerUnderlying) {
    log(`quoting ${q.perUnderlying} series per underlying: the book allows ${ORDER_BUDGET / 2} two-sided quotes per account`);
  }

  let stopping = false;
  const stop = async () => {
    if (stopping) process.exit(1);
    stopping = true;
    if (cfg.cancelOnExit) {
      log("cancelling open orders… (Ctrl-C again to skip)");
      log(`cancelled ${await q.cancelAll()} order(s)`);
    }
    process.exit(0);
  };
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());

  const minNotional = toNumber(BigInt(await client.read(client.book.min_notional(), "orderbook")));
  while (!stopping) {
    const t0 = Date.now();
    await q.pass(minNotional).catch((e) => log(`pass failed: ${(e as Error).message}`));
    await q.collect().catch((e) => log(`collect failed: ${(e as Error).message}`));
    const spotsText = cfg.underlyings.map((u) => `${u} ${spots[u]}`).join(", ");
    log(`pass done in ${((Date.now() - t0) / 1000).toFixed(0)}s (${spotsText}); next in ${cfg.intervalSec}s`);
    await sleep(cfg.intervalSec * 1_000);
  }
}

main().catch((e) => {
  console.error(`maker: ${(e as Error).message}`);
  process.exit(1);
});
