/**
 * Turns on passkey smart wallets for a live testnet deployment, without
 * redeploying:
 *   sponsor account → core upgrade (smart wallets get a position index) →
 *   core.set_account_code → deployments/*.json + .env
 *
 * Idempotent. Build the contracts first (`pnpm build:contracts`).
 * Usage: pnpm tsx scripts/enable-passkeys.ts
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const CONFIG_DIR = resolve(ROOT, ".stellar-keys");
const NETWORK = "testnet";
/** The OpenZeppelin smart account and WebAuthn verifier on testnet (see smart-account-kit). */
const PASSKEY = {
  walletWasmHash: "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1",
  webauthnVerifier: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F",
};

function stellar(args: string[], opts: { quiet?: boolean } = {}): string {
  const sep = args.indexOf("--");
  const full =
    sep === -1 ? [...args, "--config-dir", CONFIG_DIR] : [...args.slice(0, sep), "--config-dir", CONFIG_DIR, ...args.slice(sep)];
  if (!opts.quiet) console.log(`  $ stellar ${args.join(" ").slice(0, 160)}`);
  return execFileSync("stellar", full, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function key(name: string) {
  try {
    stellar(["keys", "public-key", name], { quiet: true });
  } catch {
    stellar(["keys", "generate", name, "--network", NETWORK, "--fund"]);
  }
  return { address: stellar(["keys", "public-key", name], { quiet: true }), secret: stellar(["keys", "secret", name], { quiet: true }) };
}

const invoke = (id: string, fn: string, args: string[]) =>
  stellar(["contract", "invoke", "--id", id, "--source-account", "kairos-admin", "--network", NETWORK, "--send", "yes", "--", fn, ...args]);

const deployments = readdirSync(resolve(ROOT, "deployments")).filter((f) => f.endsWith(".json"));
const core = JSON.parse(readFileSync(resolve(ROOT, "deployments/testnet.json"), "utf8")).contracts.core as string;

console.log("1/4 sponsor account");
const sponsor = key("kairos-sponsor");

console.log("2/4 core upgrade");
const wasm = "target/wasm32v1-none/release/options_core.wasm";
const wasmHash = stellar(["contract", "upload", "--wasm", wasm, "--source-account", "kairos-admin", "--network", NETWORK]);
invoke(core, "upgrade", ["--wasm_hash", wasmHash]);

console.log("3/4 smart wallets are accounts");
invoke(core, "set_account_code", ["--wasm_hash", PASSKEY.walletWasmHash, "--enabled", "true"]);

console.log("4/4 deployments + .env");
for (const file of deployments) {
  const path = resolve(ROOT, "deployments", file);
  const dep = JSON.parse(readFileSync(path, "utf8"));
  if (dep.contracts.core !== core) continue;
  dep.accounts.sponsor = sponsor.address;
  dep.passkey = PASSKEY;
  writeFileSync(path, JSON.stringify(dep, null, 2) + "\n");
}
if (!readFileSync(resolve(ROOT, ".env"), "utf8").includes("SPONSOR_SECRET=")) {
  appendFileSync(resolve(ROOT, ".env"), `SPONSOR_SECRET=${sponsor.secret}\n`);
}
console.log(`done: core code ${wasmHash}, sponsor ${sponsor.address}`);
