/**
 * Vault bot: `pnpm vault-bot`.
 *
 *   pnpm vault-bot                       run until Ctrl-C
 *   pnpm vault-bot --config other.json   use another config file
 *
 * Vaults sell their rounds in an on-chain Dutch auction, and every step is
 * open to anyone: starting a round, buying, re-pricing after a spot move and
 * settling. This bot does each of them the moment it becomes possible, so
 * rounds run on time, and it backstops auctions nobody else wants by buying
 * what is left at the floor once a grace period has passed. It holds no
 * special role: if it stops, anyone (or the Vaults page) can do the same.
 *
 * It uses its own key (created and funded on testnet), no relay keys.
 * See docs/VAULT-BOT.md.
 */
import { KairosClient, OptionKind, VaultGuard, keypairSigner, toNumber, type Series } from "@kairos/sdk";
import { balance, loadConfig, loadDeployment, loadKey, setupAccount, sleep } from "./account-setup.js";
import { pickSeries } from "./schedule.js";

export interface VaultBotConfig {
  /** Deployment: `deployments/<network>.json`, or a path to such a file. */
  network: string;
  /** Environment variable holding the account's secret key (S…). */
  secretEnv: string;
  /** File holding the secret when the variable is unset; created on testnet. Relative to this config. */
  keyFile: string;
  /** Vault ids to run; empty runs every vault in the deployment. */
  vaults: string[];
  /** Seconds between passes. */
  intervalSec: number;
  /** Buy what is left at the floor once the auction has sat there this long. */
  backstop: boolean;
  floorGraceSec: number;
  /** Most the backstop spends per round, by asset (whole units, before the taker fee). */
  maxSpend: Record<string, number>;
  /** Testnet only: create, fund, trustline and faucet the account when needed. */
  autoSetup: boolean;
}

const DEFAULTS: VaultBotConfig = {
  network: "testnet-auction",
  secretEnv: "KAIROS_VAULT_BOT_SECRET",
  keyFile: ".kairos-vault-bot-key",
  vaults: [],
  intervalSec: 30,
  backstop: true,
  floorGraceSec: 600,
  maxSpend: { XLM: 2_000, ETH: 0.5, USDC: 500 },
  autoSetup: true,
};

/** Settlement prices land a little after expiry (Reflector writes the bucket once it closes). */
const SETTLE_DELAY = 90;

const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), "[vault-bot]", ...a);

async function main() {
  const { cfg, path } = loadConfig(DEFAULTS, "vault-bot.config.json", log);
  const d = loadDeployment(cfg.network);
  const testnet = d.network.startsWith("testnet");
  const kp = loadKey(cfg.secretEnv, cfg.keyFile, path, testnet, log);
  const client = new KairosClient(d, keypairSigner(kp, d.networkPassphrase));
  const me = kp.publicKey();
  const vaults = d.vaults.filter((v) => cfg.vaults.length === 0 || cfg.vaults.includes(v.id));
  if (vaults.length === 0) throw new Error(`no vaults to run on ${d.network}`);
  log(`${d.network}: running ${vaults.map((v) => v.name).join(", ")} from ${me}`);
  if (cfg.autoSetup && testnet) await setupAccount(client, d, me, log);

  let series: Series[] = [];
  let seriesAt = 0;
  const listed = async () => {
    if (Date.now() - seriesAt > 60_000) {
      series = await client.listSeries();
      seriesAt = Date.now();
    }
    return series;
  };
  /** Spent by the backstop per `vault:round`, in whole units. */
  const spent = new Map<string, number>();
  /** Last "nothing to start" message per vault, to log it once. */
  const idleNote = new Map<string, string>();

  async function runVault(v: (typeof vaults)[number]) {
    const now = Math.floor(Date.now() / 1000);
    const info = await client.vaultInfo(v.id);
    const round = info.round_active ? await client.vaultRound(v.id) : null;

    if (!round) {
      if (BigInt(info.total_assets) <= 0n) return;
      const p = info.params;
      const spot = toNumber(await client.spot(v.underlying));
      const kind = v.strategy === "call" ? OptionKind.Call : OptionKind.Put;
      const rules = {
        minOtmBps: Number(p.min_otm_bps),
        maxOtmBps: Number(p.max_otm_bps),
        minTte: Number(p.min_expiry_secs) + Number(p.auction_secs),
        maxTte: Number(p.max_expiry_secs),
      };
      const s = pickSeries(await listed(), v.underlying, kind, spot, rules, now);
      if (!s) {
        const note = `no listed series fits (spot ${spot})`;
        if (idleNote.get(v.id) !== note) log(`${v.name}: ${note}; waiting for listings`);
        idleNote.set(v.id, note);
        return;
      }
      idleNote.delete(v.id);
      const r = await client.vaultStart(v.id, s.id);
      log(`${v.name}: started round ${r.index} on series ${s.id} (strike ${toNumber(s.strike)}), ${toNumber(BigInt(r.size))} options`);
      return;
    }

    if (now >= Number(round.expiry) + SETTLE_DELAY) {
      const r = await client.vaultSettle(v.id);
      log(`${v.name}: settled round ${r.index}: sold ${toNumber(BigInt(r.sold))}/${toNumber(BigInt(r.size))}, premium ${toNumber(BigInt(r.premium))}, loss ${toNumber(BigInt(r.loss))}`);
      return;
    }

    const a = await client.vaultAuction(v.id);
    if (!a) return;
    if (a.guard === VaultGuard.SpotMoved) {
      await client.vaultReprice(v.id);
      log(`${v.name}: spot moved past the guard; re-priced round ${round.index}`);
      return;
    }
    const floorSince = Number(round.auction_start) + Number(info.params.auction_secs);
    if (!cfg.backstop || a.guard !== VaultGuard.Open || now < floorSince + cfg.floorGraceSec) return;

    // Backstop: buy what is left at the floor, within this round's budget and the account's balance.
    const key = `${v.id}:${round.index}`;
    const budget = (cfg.maxSpend[v.asset] ?? 0) - (spent.get(key) ?? 0);
    const fees = await client.fees();
    const price = toNumber(BigInt(a.price));
    const held = await balance(client, d.assets[v.asset].contract, me);
    const perOption = price * (1 + Number(fees.taker_bps) / 10_000);
    const affordable = Math.min(budget / price, held / perOption);
    const remaining = toNumber(BigInt(a.remaining));
    const minFill = toNumber(BigInt(a.min_fill));
    const amount = Math.min(remaining, Math.floor(affordable * 1e7) / 1e7);
    if (amount < remaining && amount < minFill) {
      if (!spent.has(key)) log(`${v.name}: floor reached but the backstop cannot cover a minimum fill (${minFill}); leaving it`);
      spent.set(key, spent.get(key) ?? 0);
      return;
    }
    const units = BigInt(Math.round(amount * 1e7));
    const cost = toNumber(BigInt(await client.vaultBuy(v.id, units, BigInt(a.price))));
    spent.set(key, (spent.get(key) ?? 0) + cost);
    log(`${v.name}: backstop bought ${amount} at the floor (${price} ${v.asset}) for ${cost} ${v.asset}`);
  }

  /** Redeems longs the bot bought once their series has settled. */
  async function redeem() {
    const now = Date.now() / 1000;
    for (const p of await client.positions(me)) {
      if (BigInt(p.long) <= 0n) continue;
      const s = (await listed()).find((x) => x.id === p.series_id);
      if (!s || s.expiry > now) continue;
      if (!(await client.settlement(s.id).catch(() => null))) continue;
      await client.redeem(s.id).then(
        (paid) => log(`redeemed series ${s.id}: ${toNumber(BigInt(paid as bigint))}`),
        (e) => log(`redeem ${s.id} failed: ${(e as Error).message}`),
      );
    }
  }

  let stopping = false;
  process.on("SIGINT", () => (stopping ? process.exit(1) : ((stopping = true), log("stopping after this pass…"))));
  process.on("SIGTERM", () => process.exit(0));
  while (!stopping) {
    for (const v of vaults) {
      await runVault(v).catch((e) => log(`${v.name}: ${(e as Error).message}`));
    }
    await redeem().catch((e) => log(`redeem pass failed: ${(e as Error).message}`));
    await sleep(cfg.intervalSec * 1_000);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(`vault-bot: ${(e as Error).message}`);
  process.exit(1);
});
