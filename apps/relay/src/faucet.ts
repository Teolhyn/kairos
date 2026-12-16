/** Testnet faucet: test USDC and underlyings from the issuer (XLM comes from friendbot). */
import { Asset, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { deployment, keys, reader, server } from "./env.js";

const AMOUNTS: Record<string, string> = { USDC: "25000", BTC: "0.5", ETH: "5", SOL: "50", XRP: "2000" };
/** Only assets this deployment actually issues. */
const DRIP = Object.fromEntries(Object.entries(AMOUNTS).filter(([code]) => deployment.assets[code]?.issuer));
const COOLDOWN_MS = 60 * 60 * 1000;
/** Drips per hour across all addresses: new addresses are free to make, so the per-address cooldown alone limits nothing. */
const GLOBAL_PER_HOUR = 120;
const last = new Map<string, number>();
let recent: number[] = [];

export class FaucetError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 | 429,
    readonly missing?: string[],
  ) {
    super(message);
  }
}

export async function drip(address: string): Promise<{ hash: string; amounts: Record<string, string> }> {
  if (!/^G[A-Z2-7]{55}$/.test(address)) throw new FaucetError("invalid account address", 400);
  const prev = last.get(address) ?? 0;
  if (Date.now() - prev < COOLDOWN_MS) throw new FaucetError("one drip per hour", 429);
  recent = recent.filter((t) => Date.now() - t < COOLDOWN_MS);
  if (recent.length >= GLOBAL_PER_HOUR) throw new FaucetError("faucet is busy, try again later", 429);
  const missing = await reader.missingTrustlines(address);
  if (missing.length) throw new FaucetError("add trustlines first", 409, missing);

  const account = await server.getAccount(keys.issuer.publicKey());
  const b = new TransactionBuilder(account, { fee: "10000", networkPassphrase: deployment.networkPassphrase });
  for (const [code, amount] of Object.entries(DRIP)) {
    b.addOperation(
      Operation.payment({ destination: address, asset: new Asset(code, keys.issuer.publicKey()), amount }),
    );
  }
  const tx = b.setTimeout(60).build();
  tx.sign(keys.issuer);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error("faucet payment failed");
  await server.pollTransaction(sent.hash);
  last.set(address, Date.now());
  recent.push(Date.now());
  for (const [a, t] of last) if (Date.now() - t >= COOLDOWN_MS) last.delete(a);
  return { hash: sent.hash, amounts: DRIP };
}
