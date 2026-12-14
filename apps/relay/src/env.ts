/** Deployment, keys and clients shared by every relay module. */
import { KairosClient, keypairSigner, type Deployment } from "@kairos/sdk";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../../..");
try {
  process.loadEnvFile(resolve(ROOT, ".env"));
} catch {
  /* env provided by the host */
}

export const deployment = JSON.parse(
  readFileSync(resolve(ROOT, `deployments/${process.env.NETWORK ?? "testnet"}.json`), "utf8"),
) as Deployment;

function secret(name: string): Keypair {
  const s = process.env[name];
  if (!s) throw new Error(`${name} missing: run pnpm setup:testnet`);
  return Keypair.fromSecret(s);
}

export const keys = {
  keeper: secret("KEEPER_SECRET"),
  maker: secret("MAKER_SECRET"),
  issuer: secret("ISSUER_SECRET"),
};

const pass = deployment.networkPassphrase;
export const server = new rpc.Server(deployment.rpcUrl);
export const reader = new KairosClient(deployment);
export const keeper = new KairosClient(deployment, keypairSigner(keys.keeper, pass));
export const maker = new KairosClient(deployment, keypairSigner(keys.maker, pass));
export const makerSigner = keypairSigner(keys.maker, pass);

export const PORT = Number(process.env.PORT ?? 8790);

/** Serializes work that shares one account's sequence number. */
export class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

export const keeperLock = new Mutex();
export const makerLock = new Mutex();

export const log = (scope: string, ...args: unknown[]) =>
  console.log(new Date().toISOString().slice(11, 19), `[${scope}]`, ...args);

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs `fn` over `items` with at most `n` in flight. */
export async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}
