/**
 * Shared by the standalone bots (`pnpm maker`, `pnpm vault-bot`): loading a
 * deployment and a key, and on testnet creating, funding and trustlining
 * the account. They use no relay keys.
 */
import { KairosClient, nativeToScVal, toNumber, type Deployment } from "@kairos/sdk";
import { Address, Keypair } from "@stellar/stellar-sdk";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";

export const ROOT = resolve(import.meta.dirname, "../../..");
/** Where the user ran pnpm from: config paths resolve against it. */
export const here = process.env.INIT_CWD ?? process.cwd();

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export type Log = (...a: unknown[]) => void;

/** `deployments/<network>.json`, or a path to such a file. */
export function loadDeployment(network: string): Deployment {
  const file = network.endsWith(".json") ? (isAbsolute(network) ? network : resolve(here, network)) : resolve(ROOT, `deployments/${network}.json`);
  return JSON.parse(readFileSync(file, "utf8")) as Deployment;
}

/**
 * The account's key: from the `secretEnv` variable, else from `keyFile`
 * (next to the config). On testnet a missing key file is created.
 */
export function loadKey(secretEnv: string, keyFile: string, configPath: string, testnet: boolean, log: Log): Keypair {
  const env = process.env[secretEnv];
  if (env) return Keypair.fromSecret(env.trim());
  const file = resolve(dirname(configPath), keyFile);
  if (existsSync(file)) return Keypair.fromSecret(readFileSync(file, "utf8").trim());
  if (!testnet) throw new Error(`set ${secretEnv} to your account's secret key`);
  const kp = Keypair.random();
  writeFileSync(file, kp.secret() + "\n", { mode: 0o600 });
  log(`created a new testnet key in ${file} (keep it private)`);
  return kp;
}

/** Reads a JSON config, writing `defaults` first if the file does not exist. */
export function loadConfig<T extends object>(defaults: T, fallback: string, log: Log): { cfg: T; path: string } {
  const i = process.argv.indexOf("--config");
  const path = resolve(here, i > 0 ? process.argv[i + 1] : fallback);
  if (!existsSync(path)) {
    writeFileSync(path, JSON.stringify(defaults, null, 2) + "\n");
    log(`created ${path} with defaults; edit it and restart to change it`);
  }
  return { cfg: { ...defaults, ...JSON.parse(readFileSync(path, "utf8")) } as T, path };
}

export async function balance(client: KairosClient, token: string, address: string): Promise<number> {
  const v = await client.simulate(token, "balance", [nativeToScVal(Address.fromString(address), { type: "address" })]).catch(() => 0n);
  return toNumber(BigInt(v as bigint));
}

/** Testnet: funds the account, adds trustlines and asks the faucet for test assets. */
export async function setupAccount(client: KairosClient, d: Deployment, address: string, log: Log) {
  try {
    await client.server.getAccount(address);
  } catch {
    if (!d.friendbotUrl) throw new Error(`account ${address} does not exist; fund it first`);
    log("funding the account with friendbot…");
    await fetch(`${d.friendbotUrl}?addr=${address}`);
    for (let i = 0; i < 10; i++) {
      if (await client.server.getAccount(address).then(() => true, () => false)) break;
      await sleep(2_000);
    }
  }
  const missing = await client.missingTrustlines(address);
  if (missing.length) {
    log(`adding trustlines: ${missing.join(", ")}`);
    await client.addTrustlines(missing);
  }
  const usdc = await balance(client, d.assets.USDC.contract, address);
  const faucet = process.env.FAUCET_URL ?? d.faucetUrl ?? d.relayUrl;
  if (usdc < 1_000 && faucet) {
    log("asking the faucet for test assets…");
    const res = await fetch(`${faucet}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address }),
    }).catch(() => undefined);
    if (!res?.ok) log(`faucet unavailable (${res?.status ?? "no relay"}); fund the account with test assets yourself`);
  }
}
