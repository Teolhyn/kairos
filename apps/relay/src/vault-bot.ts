/**
 * Vault bot: `pnpm vault-bot`.
 *
 *   pnpm vault-bot                       run until Ctrl-C
 *   pnpm vault-bot --config other.json   use another config file
 *
 * Vaults sell their rounds in an on-chain Dutch auction, and every step is
 * open to anyone: starting a round, buying, re-pricing after a spot move and
 * settling. This bot starts, re-prices and settles rounds the moment each
 * becomes possible, so rounds run on time. It never buys: the vault prices
 * its own options on-chain, and what nobody buys simply stays unsold. It
 * holds no special role: if it stops, anyone (or the Vaults page) can do
 * the same.
 *
 * It uses its own key (created and funded on testnet), no relay keys.
 * See docs/VAULT-BOT.md.
 */
import { KairosClient, KairosError, OptionKind, VaultGuard, keypairSigner, roundCandidates, toNumber, type Series } from "@kairos/sdk";
import { loadConfig, loadDeployment, loadKey, setupAccount, sleep } from "./account-setup.js";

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
  /** Testnet only: create, fund, trustline and faucet the account when needed. */
  autoSetup: boolean;
}

const DEFAULTS: VaultBotConfig = {
  network: "testnet",
  secretEnv: "KAIROS_VAULT_BOT_SECRET",
  keyFile: ".kairos-vault-bot-key",
  vaults: [],
  intervalSec: 30,
  autoSetup: true,
};

/** Settlement prices land a little after expiry (Reflector writes the bucket once it closes). */
const SETTLE_DELAY = 90;

const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), "[vault-bot]", ...a);

async function main() {
  const { cfg, path } = loadConfig(DEFAULTS, "vault-bot.config.json", log);
  // NETWORK (as for the relay) overrides the config file.
  const d = loadDeployment(process.env.NETWORK ?? cfg.network);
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
      const candidates = roundCandidates(await listed(), v.underlying, kind, spot, rules, now);
      const idle = (note: string) => {
        if (idleNote.get(v.id) !== note) log(`${v.name}: ${note}; waiting`);
        idleNote.set(v.id, note);
        return null;
      };
      if (candidates.length === 0) return void idle(`no listed series fits (spot ${spot})`);
      const r = await client.vaultStart(v.id, candidates.map((s) => s.id)).catch((e: unknown) => {
        if (!(e instanceof KairosError && e.contract === "vault")) throw e;
        if (e.code === 22) return idle("the oracle's recent history is too thin to measure volatility");
        if (e.code === 23) return idle(`every listed series is worth too little to sell (spot ${spot})`);
        throw e;
      });
      if (!r) return;
      idleNote.delete(v.id);
      log(
        `${v.name}: started round ${r.index} on series ${r.series_id} (strike ${toNumber(BigInt(r.strike))}), ${toNumber(BigInt(r.size))} options, ` +
          `value ${toNumber(BigInt(r.value))} ${v.asset} at ${(r.vol_bps / 100).toFixed(1)}% vol`,
      );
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
  }

  let stopping = false;
  process.on("SIGINT", () => (stopping ? process.exit(1) : ((stopping = true), log("stopping after this pass…"))));
  process.on("SIGTERM", () => process.exit(0));
  while (!stopping) {
    for (const v of vaults) {
      await runVault(v).catch((e) => log(`${v.name}: ${(e as Error).message}`));
    }
    await sleep(cfg.intervalSec * 1_000);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(`vault-bot: ${(e as Error).message}`);
  process.exit(1);
});
