/**
 * Fee sponsor for passkey smart wallets. A contract account cannot be a
 * transaction's source, so the wallet signs only its own authorizations and
 * posts the bare call here; the sponsor wraps it in a transaction from its own
 * account, pays the fee and submits it. See sponsor-policy.ts for what it
 * accepts. It speaks the smart-account relayer protocol, so smart-account-kit
 * can use it as its `relayerUrl`.
 */
import { Address, BASE_FEE, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { deployment, keys, Mutex, server } from "./env.js";
import { RateLimit } from "./ratelimit.js";
import { SponsorError, checkSponsoredCall, type SponsorPolicy } from "./sponsor-policy.js";
import { recordBirth } from "./wallets.js";

/** Most the sponsor pays in resource fees for one call: 5 XLM. */
const MAX_RESOURCE_FEE = 50_000_000n;
/** Calls per wallet, and across all wallets, per minute. */
const limit = new RateLimit(20, 240, 60_000);
/** One sponsor account, one sequence number: transactions go out one at a time. */
const lock = new Mutex();

const policy: SponsorPolicy = {
  contracts: new Set([
    deployment.contracts.core,
    deployment.contracts.orderbook,
    deployment.contracts.rfq,
    ...deployment.vaults.map((v) => v.id),
  ]),
  walletWasmHash: deployment.passkey?.walletWasmHash,
};

export async function sponsor(body: unknown): Promise<{ hash: string; returnValue?: string }> {
  const source = keys.sponsor;
  if (!source) throw new SponsorError("sponsoring is not configured", 503);
  const { func, auth, caller } = checkSponsoredCall(body, policy);
  if (limit.check(caller)) throw new SponsorError("too many transactions, try again in a minute", 429);
  limit.hit(caller);

  return lock.run(async () => {
    const tx = new TransactionBuilder(await server.getAccount(source.publicKey()), {
      fee: BASE_FEE,
      networkPassphrase: deployment.networkPassphrase,
    })
      .addOperation(Operation.invokeHostFunction({ func, auth }))
      .setTimeout(30)
      .build();
    // With every signature in place, simulation checks them and prices the call exactly.
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new SponsorError(sim.error);
    if (BigInt(sim.minResourceFee) > MAX_RESOURCE_FEE) throw new SponsorError("call is too expensive to sponsor");
    const prepared = rpc.assembleTransaction(tx, sim).build();
    prepared.sign(source);

    const sent = await server.sendTransaction(prepared);
    if (sent.status === "ERROR") throw new Error(`send failed: ${sent.errorResult?.toXdr("base64")}`);
    const done = await server.pollTransaction(sent.hash, { attempts: 30 });
    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`transaction ${sent.hash} ${done.status}`);
    // A new wallet: remember where it was born, so its passkey can find it from any device.
    if (caller === "deploy" && done.returnValue) {
      recordBirth(Address.fromScVal(done.returnValue).toString(), { hash: sent.hash, ledger: done.ledger });
    }
    return { hash: sent.hash, returnValue: done.returnValue?.toXdr("base64") };
  });
}
