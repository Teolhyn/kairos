/**
 * One-shot Kairos testnet bootstrap:
 *   accounts (friendbot) → test USDC/BTC/ETH/SOL/XRP + SACs → trustlines & mints →
 *   oracle (Reflector, or mock fallback) → core, order book, RFQ → 3 vaults →
 *   deployments/testnet.json + .env (secrets, gitignored)
 *
 * Keys live in ./.stellar-keys (project-local CLI config dir, gitignored).
 * Usage: pnpm setup:testnet [--fresh] [--mock-oracle]
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { updateEnv } from "./kairos/env-file.js";
import { VAULT_PARAMS } from "./vault-params.js";

const ROOT = resolve(import.meta.dirname, "..");
const CONFIG_DIR = resolve(ROOT, ".stellar-keys");
const NETWORK = "testnet";
const RPC_URL = "https://soroban-testnet.stellar.org";
const PASSPHRASE = "Test SDF Network ; September 2015";
const WASM = resolve(ROOT, "target/wasm32v1-none/release");
/** Reflector "external CEX/DEX" feed on testnet (SEP-40, 14 decimals, 5-min resolution). */
const REFLECTOR = process.env.REFLECTOR_ORACLE ?? "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63";
const UNDERLYINGS = ["XLM", "BTC", "ETH", "SOL", "XRP"] as const;
/**
 * Passkey wallets use the OpenZeppelin smart account (stellar-accounts v0.8.0)
 * and its WebAuthn verifier, both already on testnet; see smart-account-kit.
 */
const PASSKEY = {
  walletWasmHash: "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
  webauthnVerifier: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F",
};
const fresh = process.argv.includes("--fresh");
const forceMock = process.argv.includes("--mock-oracle");
const ONE = 10_000_000n;

function stellar(args: string[], opts: { quiet?: boolean } = {}): string {
  // Global flags must precede a contract-invoke `--` separator.
  const sep = args.indexOf("--");
  const full =
    sep === -1
      ? [...args, "--config-dir", CONFIG_DIR]
      : [...args.slice(0, sep), "--config-dir", CONFIG_DIR, ...args.slice(sep)];
  if (!opts.quiet) console.log(`  $ stellar ${args.join(" ").slice(0, 160)}`);
  return execFileSync("stellar", full, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function key(name: string): { name: string; address: string; secret: string; created: boolean } {
  let exists = true;
  try {
    stellar(["keys", "public-key", name], { quiet: true });
  } catch {
    exists = false;
  }
  if (!exists || fresh) {
    stellar(["keys", "generate", name, "--network", NETWORK, "--fund", "--overwrite"]);
  } else {
    try {
      stellar(["keys", "fund", name, "--network", NETWORK], { quiet: true });
    } catch {
      /* already funded */
    }
  }
  return {
    name,
    created: !exists || fresh,
    address: stellar(["keys", "public-key", name], { quiet: true }),
    secret: stellar(["keys", "secret", name], { quiet: true }),
  };
}

const tx = (args: string[], source: string) =>
  stellar(["tx", "new", ...args, "--source-account", source, "--network", NETWORK]);

function invoke(id: string, source: string, fn: string, args: string[] = []): string {
  return stellar(["contract", "invoke", "--id", id, "--source-account", source, "--network", NETWORK, "--send", "yes", "--", fn, ...args]);
}

function view(id: string, fn: string, args: string[] = []): string {
  return stellar(
    ["contract", "invoke", "--id", id, "--source-account", "kairos-admin", "--network", NETWORK, "--send", "no", "--", fn, ...args],
    { quiet: true },
  );
}

function sac(asset: string): string {
  try {
    return stellar(["contract", "asset", "deploy", "--asset", asset, "--source-account", "kairos-admin", "--network", NETWORK]);
  } catch {
    return stellar(["contract", "id", "asset", "--asset", asset, "--network", NETWORK], { quiet: true });
  }
}

function deploy(wasm: string, ctor: string[]): string {
  return stellar([
    "contract", "deploy", "--wasm", `${WASM}/${wasm}.wasm`, "--source-account", "kairos-admin", "--network", NETWORK,
    "--", ...ctor,
  ]);
}

/** Reads `{price, timestamp}` for each underlying; null if the oracle is unusable. */
function probeReflector(): Record<string, number> | null {
  try {
    const decimals = Number(view(REFLECTOR, "decimals"));
    const now = Math.floor(Date.now() / 1000);
    const prices: Record<string, number> = {};
    for (const u of UNDERLYINGS) {
      const raw = view(REFLECTOR, "lastprice", ["--asset", JSON.stringify({ Other: u })]);
      const data = JSON.parse(raw) as { price: string; timestamp: number } | null;
      if (!data || now - Number(data.timestamp) > 1_800) return null;
      prices[u] = Number(BigInt(data.price)) / 10 ** decimals;
    }
    return prices;
  } catch (e) {
    console.warn(`  Reflector probe failed: ${(e as Error).message.split("\n")[0]}`);
    return null;
  }
}

// ---------------------------------------------------------------------------

console.log("1/8 accounts");
const admin = key("kairos-admin");
const issuer = key("kairos-issuer");
const keeper = key("kairos-keeper");
const maker = key("kairos-maker");
// More accounts to rest book quotes on (the book caps open orders per account).
const bookMakers = [2, 3, 4, 5].map((n) => key(`kairos-maker-${n}`));
const alice = key("kairos-alice");
// Pays the fees of passkey smart wallets (the relay's /sponsor).
const sponsor = key("kairos-sponsor");
// Extra friendbot accounts top the maker up with XLM (covered-call collateral and premium).
for (let i = 0; i < 4; i++) {
  const donor = key(`kairos-donor-${i}`);
  if (donor.created) tx(["payment", "--destination", maker.address, "--amount", (9_900n * ONE).toString()], donor.name);
}

console.log("2/8 test assets");
const ASSETS = {
  USDC: `USDC:${issuer.address}`,
  BTC: `BTC:${issuer.address}`,
  ETH: `ETH:${issuer.address}`,
  SOL: `SOL:${issuer.address}`,
  XRP: `XRP:${issuer.address}`,
};
for (const who of [admin, maker, ...bookMakers, alice]) {
  for (const line of Object.values(ASSETS)) {
    try {
      tx(["change-trust", "--line", line], who.name);
    } catch {
      console.warn(`  trustline ${line.split(":")[0]} for ${who.name} exists`);
    }
  }
}
const mint = (to: string, asset: string, units: bigint) =>
  tx(["payment", "--destination", to, "--asset", asset, "--amount", (units * ONE).toString()], issuer.name);
mint(maker.address, ASSETS.USDC, 5_000_000n);
mint(maker.address, ASSETS.BTC, 100n);
mint(maker.address, ASSETS.ETH, 2_000n);
mint(maker.address, ASSETS.SOL, 20_000n);
mint(maker.address, ASSETS.XRP, 2_000_000n);
for (const m of bookMakers) {
  mint(m.address, ASSETS.USDC, 5_000_000n);
  mint(m.address, ASSETS.BTC, 100n);
  mint(m.address, ASSETS.ETH, 2_000n);
  mint(m.address, ASSETS.SOL, 20_000n);
  mint(m.address, ASSETS.XRP, 2_000_000n);
}
mint(alice.address, ASSETS.USDC, 50_000n);
mint(alice.address, ASSETS.BTC, 1n);
mint(alice.address, ASSETS.ETH, 20n);
const tokens = {
  USDC: sac(ASSETS.USDC),
  BTC: sac(ASSETS.BTC),
  ETH: sac(ASSETS.ETH),
  SOL: sac(ASSETS.SOL),
  XRP: sac(ASSETS.XRP),
  XLM: stellar(["contract", "id", "asset", "--asset", "native", "--network", NETWORK], { quiet: true }),
};
console.log(tokens);

console.log("3/8 oracle");
const reflectorPrices = forceMock ? null : probeReflector();
let oracle: { kind: "reflector" | "mock"; address: string };
if (reflectorPrices) {
  console.log(`  using Reflector ${REFLECTOR}`, reflectorPrices);
  oracle = { kind: "reflector", address: REFLECTOR };
} else {
  // Mock: the keeper pushes prices. Seed with sensible defaults.
  const mockId = deploy("mock_oracle", ["--admin", keeper.address, "--decimals", "14", "--resolution", "300"]);
  const seed: Record<string, number> = { XLM: 0.25, BTC: 100_000, ETH: 3_500, SOL: 150, XRP: 2 };
  const ts = Math.floor(Date.now() / 1000) - 5;
  for (const u of UNDERLYINGS) {
    const price = BigInt(Math.round(seed[u] * 1e7)) * 10_000_000n;
    invoke(mockId, keeper.name, "set_price", ["--asset", JSON.stringify({ Other: u }), "--price", price.toString(), "--timestamp", String(ts)]);
  }
  oracle = { kind: "mock", address: mockId };
}

console.log("4/8 core");
const core = deploy("options_core", ["--admin", admin.address, "--usdc", tokens.USDC, "--treasury", admin.address]);
for (const u of UNDERLYINGS) {
  invoke(core, admin.name, "set_underlying", [
    "--config",
    JSON.stringify({
      symbol: u,
      token: tokens[u],
      oracle: oracle.address,
      oracle_asset: { Other: u },
      max_price_age: 900,
      enabled: true,
    }),
  ]);
}
invoke(core, admin.name, "set_lister", ["--lister", keeper.address, "--enabled", "true"]);
invoke(core, admin.name, "set_guardian", ["--guardian", keeper.address]);
// Passkey wallets are user accounts: index their positions like any account's.
invoke(core, admin.name, "set_account_code", ["--wasm_hash", PASSKEY.walletWasmHash, "--enabled", "true"]);

console.log("5/8 order book + RFQ");
const orderbook = deploy("orderbook", ["--admin", admin.address, "--core", core]);
const rfq = deploy("rfq", ["--admin", admin.address, "--core", core]);
for (const u of UNDERLYINGS) invoke(rfq, admin.name, "set_premium_token", ["--token", tokens[u], "--allowed", "true"]);

console.log("6/8 vaults");
const vault = (name: string, underlying: string, kind: number, asset: string) =>
  deploy("vault", [
    "--admin", admin.address, "--core", core,
    "--name", name, "--underlying", underlying, "--kind", String(kind), "--asset", asset, "--params", JSON.stringify(VAULT_PARAMS),
  ]);
const vaults = [
  { id: vault("XLM Covered Call", "XLM", 0, tokens.XLM), name: "XLM Covered Call", underlying: "XLM", strategy: "call", asset: "XLM" },
  { id: vault("ETH Covered Call", "ETH", 0, tokens.ETH), name: "ETH Covered Call", underlying: "ETH", strategy: "call", asset: "ETH" },
  { id: vault("BTC Cash-Secured Put", "BTC", 1, tokens.USDC), name: "BTC Cash-Secured Put", underlying: "BTC", strategy: "put", asset: "USDC" },
];

// Empty vaults never start a round, so give each one something to sell.
mint(admin.address, ASSETS.USDC, 200_000n);
mint(admin.address, ASSETS.ETH, 20n);
const SEED: Record<string, bigint> = { XLM: 4_000n, ETH: 20n, USDC: 200_000n };
for (const v of vaults) {
  try {
    invoke(v.id, admin.name, "deposit", ["--user", admin.address, "--amount", (SEED[v.asset] * ONE).toString()]);
  } catch (e) {
    // The admin's XLM runs low after a few redeploys; the venue works without a seed.
    console.warn(`  ${v.name} starts empty: ${(e as Error).message.split("\n")[0]}`);
  }
}

console.log("7/8 write config");
const deployment = {
  network: NETWORK,
  rpcUrl: RPC_URL,
  networkPassphrase: PASSPHRASE,
  friendbotUrl: "https://friendbot.stellar.org",
  relayUrl: process.env.RELAY_URL ?? "http://localhost:8790",
  contracts: { core, orderbook, rfq },
  oracle,
  assets: {
    USDC: { code: "USDC", contract: tokens.USDC, issuer: issuer.address, decimals: 7 },
    BTC: { code: "BTC", contract: tokens.BTC, issuer: issuer.address, decimals: 7 },
    ETH: { code: "ETH", contract: tokens.ETH, issuer: issuer.address, decimals: 7 },
    SOL: { code: "SOL", contract: tokens.SOL, issuer: issuer.address, decimals: 7 },
    XRP: { code: "XRP", contract: tokens.XRP, issuer: issuer.address, decimals: 7 },
    XLM: { code: "XLM", contract: tokens.XLM, decimals: 7, native: true },
  },
  underlyings: [...UNDERLYINGS],
  vaults,
  accounts: { admin: admin.address, keeper: keeper.address, maker: maker.address, issuer: issuer.address, sponsor: sponsor.address },
  passkey: PASSKEY,
};
mkdirSync(resolve(ROOT, "deployments"), { recursive: true });
writeFileSync(resolve(ROOT, "deployments/testnet.json"), JSON.stringify(deployment, null, 2) + "\n");
const secrets: Record<string, string> = {
  KEEPER_SECRET: keeper.secret,
  MAKER_SECRET: maker.secret,
  ...Object.fromEntries(bookMakers.map((m, i) => [`MAKER${i + 2}_SECRET`, m.secret])),
  ISSUER_SECRET: issuer.secret,
  ADMIN_SECRET: admin.secret,
  ALICE_SECRET: alice.secret,
  SPONSOR_SECRET: sponsor.secret,
};
// Only the secrets are ours to regenerate: settings such as DOMAIN and PORT stay.
updateEnv(resolve(ROOT, ".env"), secrets);

console.log("8/8 done");
console.log(JSON.stringify(deployment, null, 2));
console.log("\nNext: pnpm dev:all   (relay lists series and makes markets, vault bot runs the vault rounds; web on :5173)");
