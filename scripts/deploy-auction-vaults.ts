/**
 * Deploys auction vaults (XLM and ETH covered calls, BTC cash-secured put)
 * against the core of an existing deployment, and writes a second
 * deployment file that lists them in place of the old vaults:
 *
 *   deployments/testnet.json  →  deployments/testnet-auction.json
 *
 * Everything else (core, order book, RFQ, assets, oracle) is shared, so the
 * original relay and vaults keep running untouched. The new file points the
 * UI at a second relay (:8791) and the faucet at the original one (:8790).
 *
 * Needs the built wasm (`pnpm build:contracts`) and the `kairos-admin` key in
 * ./.stellar-keys (from `pnpm setup:testnet`; copy the folder into a worktree).
 *
 * Usage: pnpm deploy:auction-vaults [--from testnet] [--to testnet-auction]
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const CONFIG_DIR = process.env.STELLAR_KEYS_DIR ?? resolve(ROOT, ".stellar-keys");
const WASM = resolve(ROOT, "target/wasm32v1-none/release/vault.wasm");
const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const FROM = arg("from", "testnet");
const TO = arg("to", "testnet-auction");
const ONE = 10_000_000n;

const base = JSON.parse(readFileSync(resolve(ROOT, `deployments/${FROM}.json`), "utf8"));
const NETWORK = base.network as string;

function stellar(args: string[]): string {
  const sep = args.indexOf("--");
  const full = sep === -1 ? [...args, "--config-dir", CONFIG_DIR] : [...args.slice(0, sep), "--config-dir", CONFIG_DIR, ...args.slice(sep)];
  console.log(`  $ stellar ${args.join(" ").slice(0, 160)}`);
  return execFileSync("stellar", full, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/**
 * Round rules for testnet. Prices are per day to expiry (scaled by the
 * square root of the days left): a one-day round starts at 0.4% of
 * collateral per option and falls to 0.05% over an hour. For a call about 5%
 * out of the money that starts near 1.4× model fair value, so most of the hour
 * is spent close to fair rather than far above it.
 */
const params = {
  min_otm_bps: 300,
  max_otm_bps: 1_500,
  min_expiry_secs: 3_600,
  max_expiry_secs: 8 * 86_400,
  start_premium_bps: 40,
  floor_premium_bps: 5,
  auction_secs: 3_600,
  max_spot_move_bps: 150,
  min_fill_bps: 100,
  deposit_cap: (100_000_000n * ONE).toString(),
};

const specs = [
  { name: "XLM Covered Call", underlying: "XLM", kind: 0, strategy: "call", asset: "XLM" },
  { name: "ETH Covered Call", underlying: "ETH", kind: 0, strategy: "call", asset: "ETH" },
  { name: "BTC Cash-Secured Put", underlying: "BTC", kind: 1, strategy: "put", asset: "USDC" },
] as const;

const admin = stellar(["keys", "public-key", "kairos-admin"]);
console.log(`deploying ${specs.length} auction vaults on ${NETWORK} against core ${base.contracts.core}`);
const vaults = specs.map((s) => {
  const id = stellar([
    "contract", "deploy", "--wasm", WASM, "--source-account", "kairos-admin", "--network", NETWORK,
    "--",
    "--admin", admin, "--core", base.contracts.core, "--name", s.name, "--underlying", s.underlying,
    "--kind", String(s.kind), "--asset", base.assets[s.asset].contract, "--params", JSON.stringify(params),
  ]);
  console.log(`  ${s.name}: ${id}`);
  return { id, name: s.name, underlying: s.underlying, strategy: s.strategy, asset: s.asset };
});

const out = { ...base, relayUrl: "http://localhost:8791", faucetUrl: base.relayUrl, vaults };
writeFileSync(resolve(ROOT, `deployments/${TO}.json`), JSON.stringify(out, null, 2) + "\n");
console.log(`wrote deployments/${TO}.json`);
console.log(`
Next:
  NETWORK=${TO} PORT=8791 DISABLE=keeper,maker pnpm --filter @kairos/relay dev
  VITE_NETWORK=${TO} pnpm --filter @kairos/web dev --port 5174
  pnpm vault-bot`);
