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
 * It then seeds the vaults from a fresh `kairos-vault-seed` account so
 * there is plenty to buy: ~45,000 XLM (friendbot, topped up by four fresh
 * donor accounts), 20 ETH and 200,000 USDC (minted by `kairos-issuer`).
 *
 * Usage: pnpm deploy:auction-vaults [--from testnet] [--to testnet-auction] [--no-seed]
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
 * Round rules for testnet. The vault values its option on-chain
 * (Black-Scholes on volatility it measures from the oracle's last 20 records,
 * times 1.1, clamped to 30–200%) and auctions it from 1.3× that value down to
 * 0.6× over an hour.
 */
const params = {
  min_otm_bps: 300,
  max_otm_bps: 1_500,
  min_expiry_secs: 3_600,
  max_expiry_secs: 8 * 86_400,
  start_mult_bps: 13_000,
  floor_mult_bps: 6_000,
  vol_mult_bps: 11_000,
  min_vol_bps: 3_000,
  max_vol_bps: 20_000,
  vol_records: 20,
  min_vol_samples: 10,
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

// ---- seed ---------------------------------------------------------------------

/** Deposits per vault, in whole units of its asset. */
const SEED: Record<string, bigint> = { XLM: 45_000n, ETH: 20n, USDC: 200_000n };

if (!process.argv.includes("--no-seed")) {
  console.log("seeding the vaults");
  const fresh = (name: string) => {
    stellar(["keys", "generate", name, "--network", NETWORK, "--fund", "--overwrite"]);
    return stellar(["keys", "public-key", name]);
  };
  const tx = (args: string[], source: string) => stellar(["tx", "new", ...args, "--source-account", source, "--network", NETWORK]);
  const seeder = fresh("kairos-vault-seed");
  // Friendbot gives 10,000 XLM per account: four donors top the seeder up.
  for (let i = 0; i < 4; i++) {
    const donor = `kairos-vault-donor-${i}`;
    fresh(donor);
    tx(["payment", "--destination", seeder, "--amount", (9_990n * ONE).toString()], donor);
  }
  for (const code of ["ETH", "USDC"]) {
    const line = `${code}:${base.assets[code].issuer}`;
    tx(["change-trust", "--line", line], "kairos-vault-seed");
    tx(["payment", "--destination", seeder, "--asset", line, "--amount", (SEED[code] * ONE).toString()], "kairos-issuer");
  }
  for (const v of vaults) {
    const amount = SEED[v.asset] * ONE;
    stellar([
      "contract", "invoke", "--id", v.id, "--source-account", "kairos-vault-seed", "--network", NETWORK, "--send", "yes",
      "--", "deposit", "--user", seeder, "--amount", amount.toString(),
    ]);
    console.log(`  ${v.name}: deposited ${SEED[v.asset]} ${v.asset}`);
  }
}
console.log(`
Next:
  NETWORK=${TO} PORT=8791 DISABLE=keeper,maker pnpm --filter @kairos/relay dev
  VITE_NETWORK=${TO} pnpm --filter @kairos/web dev --port 5174
  pnpm vault-bot`);
