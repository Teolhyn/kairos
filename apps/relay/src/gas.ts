/**
 * Keeps a quoting account able to pay fees. Without XLM it cannot even redeem
 * the collateral of its expired options, so it would never recover by itself.
 */
import type { KairosClient } from "@kairos/sdk";
import { Asset, BASE_FEE, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";

/**
 * Most XLM a quoting account pays for one transaction. They normally cost
 * under 0.5; on 2026-12-22 testnet asked up to 35 for hours, which emptied
 * every maker. Quotes wait until prices are normal again.
 */
export const MAX_FEE_XLM = 1;
/** XLM never locked as option collateral: it pays fees. */
export const XLM_RESERVE = 1_000;
/** Below this the account is topped up (testnet), or a warning is logged. */
export const XLM_LOW = 500;
/** Friendbot gives a new account 10,000 XLM; the rest covers its reserve and fee. */
const TOP_UP = 9_990;

/** The account's XLM, reserves included. Throws when it cannot be read. */
export async function xlmBalance(client: KairosClient, address: string): Promise<number> {
  return Number((await client.server.getAccountEntry(address)).balance) / 1e7;
}

/** Whether `amount` XLM can be locked up while the fee reserve stays free. */
export const canLockXlm = (balance: number, amount: number) => balance - amount >= XLM_RESERVE;

/**
 * Tops the account up when it runs low. Friendbot only funds new accounts, so
 * a throwaway one receives the XLM and passes it on.
 */
export async function ensureGas(client: KairosClient, address: string, log: (msg: string) => void) {
  const have = await xlmBalance(client, address);
  if (have >= XLM_LOW) return;
  const { friendbotUrl, networkPassphrase } = client.deployment;
  if (!friendbotUrl) return log(`LOW ON XLM: ${have.toFixed(1)} left for fees; send some to ${address}`);
  const donor = Keypair.random();
  const res = await fetch(`${friendbotUrl}?addr=${donor.publicKey()}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`friendbot answered ${res.status}`);
  const tx = new TransactionBuilder(await client.server.getAccount(donor.publicKey()), { fee: String(Number(BASE_FEE) * 100), networkPassphrase })
    .addOperation(Operation.payment({ destination: address, asset: Asset.native(), amount: String(TOP_UP) }))
    .setTimeout(60)
    .build();
  tx.sign(donor);
  const sent = await client.server.sendTransaction(tx);
  const done = await client.server.pollTransaction(sent.hash, { attempts: 20 });
  if (done.status !== "SUCCESS") throw new Error(`top-up ${sent.hash}: ${done.status}`);
  log(`low on XLM (${have.toFixed(1)}): topped up with ${TOP_UP} from friendbot`);
}
