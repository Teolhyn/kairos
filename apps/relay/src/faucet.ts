/**
 * Testnet faucet.
 *
 * - An account (`G…`) gets test USDC and underlyings from the issuer in one
 *   payment transaction; its XLM comes from friendbot.
 * - A smart wallet (`C…`) holds token balances directly, without trustlines,
 *   and is paid through the token contracts: the same assets from the issuer,
 *   and XLM that a fresh friendbot account passes on. A transaction holds one
 *   contract call and an account has one transaction in flight, so the
 *   issuer's transfers go one after another, alongside the XLM.
 */
import { Address, Asset, Keypair, Operation, StrKey, TransactionBuilder, nativeToScVal } from "@stellar/stellar-sdk";
import { invokeWithAuth, toUnits } from "@kairos/sdk";
import { deployment, issuerLock, keys, reader, server, sleep } from "./env.js";
import { RateLimit } from "./ratelimit.js";

const AMOUNTS: Record<string, string> = { USDC: "25000", BTC: "0.5", ETH: "5", SOL: "50", XRP: "2000" };
/** Only assets this deployment actually issues. */
const DRIP = Object.fromEntries(Object.entries(AMOUNTS).filter(([code]) => deployment.assets[code]?.issuer));
/** XLM a smart wallet gets: friendbot's 10,000 less what the passing account keeps for its reserve and fee. */
const WALLET_XLM = "9990";
/** One drip per address per hour, and 120 an hour in all (new addresses are free to make). */
const limit = new RateLimit(1, 120, 60 * 60 * 1000);

export class FaucetError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 | 429,
    readonly missing?: string[],
  ) {
    super(message);
  }
}

export async function drip(address: string): Promise<{ amounts: Record<string, string> }> {
  const contract = StrKey.isValidContract(address);
  if (!contract && !StrKey.isValidEd25519PublicKey(address)) throw new FaucetError("invalid address", 400);
  const wait = limit.check(address);
  if (wait) throw new FaucetError(wait === "key" ? "one drip per hour" : "faucet is busy, try again later", 429);
  if (!contract) {
    const missing = await reader.missingTrustlines(address);
    if (missing.length) throw new FaucetError("add trustlines first", 409, missing);
  }
  const amounts = contract ? await dripContract(address) : await dripAccount(address);
  limit.hit(address);
  return { amounts };
}

async function dripAccount(address: string) {
  const issuer = keys.issuer;
  await issuerLock.run(async () => {
    const b = new TransactionBuilder(await server.getAccount(issuer.publicKey()), {
      fee: "10000",
      networkPassphrase: deployment.networkPassphrase,
    });
    for (const [code, amount] of Object.entries(DRIP)) {
      b.addOperation(Operation.payment({ destination: address, asset: new Asset(code, issuer.publicKey()), amount }));
    }
    const tx = b.setTimeout(60).build();
    tx.sign(issuer);
    const sent = await server.sendTransaction(tx);
    if (sent.status === "ERROR") throw new Error("faucet payment failed");
    await server.pollTransaction(sent.hash);
  });
  return DRIP;
}

async function dripContract(address: string) {
  await Promise.all([
    issuerLock.run(async () => {
      for (const [code, amount] of Object.entries(DRIP)) {
        await transfer(keys.issuer, deployment.assets[code].contract, address, amount);
      }
    }),
    friendbotAccount().then((donor) => transfer(donor, deployment.assets.XLM.contract, address, WALLET_XLM)),
  ]);
  return { ...DRIP, XLM: WALLET_XLM };
}

/** A token `transfer` from `from`, which signs as the transaction's source. */
async function transfer(from: Keypair, token: string, to: string, amount: string) {
  await invokeWithAuth({
    server,
    networkPassphrase: deployment.networkPassphrase,
    source: from,
    contractId: token,
    method: "transfer",
    args: [new Address(from.publicKey()).toScVal(), new Address(to).toScVal(), nativeToScVal(toUnits(amount), { type: "i128" })],
  });
}

/** A new account funded by friendbot. */
async function friendbotAccount(): Promise<Keypair> {
  const kp = Keypair.random();
  const res = await fetch(`${deployment.friendbotUrl}?addr=${kp.publicKey()}`);
  if (!res.ok) throw new Error("friendbot is unavailable");
  for (let i = 0; i < 10; i++) {
    if (await server.getAccount(kp.publicKey()).then(() => true, () => false)) return kp;
    await sleep(1_000);
  }
  throw new Error("friendbot account did not appear");
}
