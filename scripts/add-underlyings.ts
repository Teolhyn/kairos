/**
 * Adds underlyings to a live testnet deployment without redeploying:
 *   test assets + SACs → trustlines & mints → core.set_underlying →
 *   rfq premium token → extra book-maker accounts → deployments/testnet.json + .env
 *
 * Idempotent: steps that already happened are skipped or harmless. With no
 * symbols it only makes sure the book-maker accounts exist and are funded.
 * Usage: pnpm tsx scripts/add-underlyings.ts [SOL XRP …]
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const CONFIG_DIR = resolve(ROOT, ".stellar-keys");
const NETWORK = "testnet";
const ONE = 10_000_000n;
const add = process.argv.slice(2).map((s) => s.toUpperCase());

function stellar(args: string[], opts: { quiet?: boolean } = {}): string {
  const sep = args.indexOf("--");
  const full =
    sep === -1 ? [...args, "--config-dir", CONFIG_DIR] : [...args.slice(0, sep), "--config-dir", CONFIG_DIR, ...args.slice(sep)];
  if (!opts.quiet) console.log(`  $ stellar ${args.join(" ").slice(0, 160)}`);
  return execFileSync("stellar", full, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function key(name: string) {
  let exists = true;
  try {
    stellar(["keys", "public-key", name], { quiet: true });
  } catch {
    exists = false;
  }
  if (!exists) stellar(["keys", "generate", name, "--network", NETWORK, "--fund"]);
  return {
    name,
    address: stellar(["keys", "public-key", name], { quiet: true }),
    secret: stellar(["keys", "secret", name], { quiet: true }),
  };
}

const tx = (args: string[], source: string) => stellar(["tx", "new", ...args, "--source-account", source, "--network", NETWORK]);
const invoke = (id: string, source: string, fn: string, args: string[]) =>
  stellar(["contract", "invoke", "--id", id, "--source-account", source, "--network", NETWORK, "--send", "yes", "--", fn, ...args]);
/** Adds a trustline; false if it already existed. */
const trust = (who: string, line: string) => {
  try {
    tx(["change-trust", "--line", line], who);
    return true;
  } catch {
    console.log(`  trustline ${line.split(":")[0]} for ${who} exists`);
    return false;
  }
};
function sac(asset: string): string {
  try {
    return stellar(["contract", "asset", "deploy", "--asset", asset, "--source-account", "kairos-admin", "--network", NETWORK]);
  } catch {
    return stellar(["contract", "id", "asset", "--asset", asset, "--network", NETWORK], { quiet: true });
  }
}

const path = resolve(ROOT, "deployments/testnet.json");
const dep = JSON.parse(readFileSync(path, "utf8"));
const admin = key("kairos-admin");
const issuer = key("kairos-issuer");
const maker = key("kairos-maker");
const alice = key("kairos-alice");
/** One book-maker account per underlying (the main maker is the first). */
const bookMakers = [2, 3, 4, 5].map((n) => key(`kairos-maker-${n}`));
const MINT: Record<string, bigint> = { USDC: 5_000_000n, BTC: 100n, ETH: 2_000n, SOL: 20_000n, XRP: 2_000_000n };
const line = (code: string) => `${code}:${issuer.address}`;

console.log("1/4 assets, trustlines, mints");
for (const code of add) {
  for (const who of [admin, maker, alice]) trust(who.name, line(code));
  tx(["payment", "--destination", maker.address, "--asset", line(code), "--amount", ((MINT[code] ?? 10_000n) * ONE).toString()], issuer.name);
  dep.assets[code] = { code, contract: sac(line(code)), issuer: issuer.address, decimals: 7 };
}
// Book makers hold every asset: USDC for puts, the underlying for covered calls.
// Funded once, when the trustline is first added.
const issued = Object.values(dep.assets as Record<string, { code: string; issuer?: string }>).filter((a) => a.issuer);
for (const m of bookMakers) {
  for (const a of issued) {
    if (trust(m.name, line(a.code))) {
      tx(["payment", "--destination", m.address, "--asset", line(a.code), "--amount", ((MINT[a.code] ?? 10_000n) * ONE).toString()], issuer.name);
    }
  }
}

console.log("2/4 core underlyings + RFQ premium tokens");
for (const code of add) {
  invoke(dep.contracts.core, admin.name, "set_underlying", [
    "--config",
    JSON.stringify({
      symbol: code,
      token: dep.assets[code].contract,
      oracle: dep.oracle.address,
      oracle_asset: { Other: code },
      max_price_age: 900,
      enabled: true,
    }),
  ]);
  invoke(dep.contracts.rfq, admin.name, "set_premium_token", ["--token", dep.assets[code].contract, "--allowed", "true"]);
  if (!dep.underlyings.includes(code)) dep.underlyings.push(code);
}

console.log("3/4 deployments/testnet.json");
writeFileSync(path, JSON.stringify(dep, null, 2) + "\n");

console.log("4/4 .env");
const env = readFileSync(resolve(ROOT, ".env"), "utf8");
bookMakers.forEach((m, i) => {
  const name = `MAKER${i + 2}_SECRET`;
  if (!env.includes(`${name}=`)) appendFileSync(resolve(ROOT, ".env"), `${name}=${m.secret}\n`);
});
console.log(`done: underlyings ${dep.underlyings.join(", ")}; book makers ${bookMakers.map((m) => m.address).join(", ")}`);
