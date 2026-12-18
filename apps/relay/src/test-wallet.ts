/**
 * A smart wallet for scripts: the same OpenZeppelin smart account a passkey
 * creates in the web app, with an Ed25519 key as its signer instead of a
 * passkey, so it runs without a browser. It signs through the same
 * `SmartSigner` path and the relay's `/sponsor` pays its fees.
 */
import type { SmartSigner, SponsoredCall, SponsoredResult } from "@kairos/sdk";
import { Address, Keypair, Operation, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { Ed25519Signer, KNOWN_AUTH_DIGEST_SCHEMES, signAuthEntryWithSigners, signerToScVal } from "smart-account-kit";
import { deployment, server } from "./env.js";

/** The Ed25519 signature verifier deployed for OpenZeppelin smart accounts on testnet. */
const ED25519_VERIFIER = "CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4";
/** Signatures stay valid this many ledgers (~8 minutes). */
const SIGNATURE_LEDGERS = 100;

/** Deploys a wallet signed for by a new Ed25519 key; `funder` pays for the deployment. */
export async function deployTestWallet(funder: Keypair, relayUrl: string): Promise<SmartSigner> {
  const wasmHash = deployment.passkey?.walletWasmHash;
  if (!wasmHash) throw new Error("deployment has no passkey wallet config");
  const signer = Ed25519Signer.fromSecret(Keypair.random().secret(), ED25519_VERIFIER);

  const op = Operation.createCustomContract({
    address: new Address(funder.publicKey()),
    wasmHash: Buffer.from(wasmHash, "hex"),
    salt: randomBytes(32),
    // __constructor(signers, policies): the default rule, with this key as its only signer.
    constructorArgs: [xdr.ScVal.scvVec([signerToScVal(signer.signer)]), xdr.ScVal.scvMap([])],
  });
  const draft = new TransactionBuilder(await server.getAccount(funder.publicKey()), {
    fee: "1000000",
    networkPassphrase: deployment.networkPassphrase,
  })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const tx = await server.prepareTransaction(draft);
  tx.sign(funder);
  const sent = await server.sendTransaction(tx);
  const done = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS || !done.returnValue) throw new Error(`wallet deploy ${done.status}`);
  const address = Address.fromScVal(done.returnValue).toString();

  return {
    address,
    authorize: async (assembled) => {
      const { sequence } = await server.getLatestLedger();
      await assembled.signAuthEntries({
        address,
        authorizeEntry: (entry: xdr.SorobanAuthorizationEntry) =>
          signAuthEntryWithSigners(entry, [signer], {
            networkPassphrase: deployment.networkPassphrase,
            authDigestScheme: KNOWN_AUTH_DIGEST_SCHEMES[wasmHash],
            // Every context the entry authorizes falls under the default rule, id 0.
            contextRuleIds: Array(contexts(entry.rootInvocation)).fill(0),
            expiration: sequence + SIGNATURE_LEDGERS,
          }),
      });
    },
    sponsor: async (call: SponsoredCall) => {
      const res = await fetch(`${relayUrl}/sponsor`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(call),
      });
      const json = (await res.json()) as { success: boolean; data?: SponsoredResult; error?: string };
      if (!json.success || !json.data) throw new Error(json.error ?? `sponsor ${res.status}`);
      return json.data;
    },
  };
}

/** Invocations in an authorization tree; the wallet's `__check_auth` sees each as a context. */
function contexts(invocation: xdr.SorobanAuthorizedInvocation): number {
  return 1 + invocation.subInvocations.reduce((n, sub) => n + contexts(sub), 0);
}
