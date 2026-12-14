/**
 * Server-side invocation with pre-signed authorization entries for other
 * accounts, including non-root ones (e.g. a maker authorizing `rfq.execute`
 * inside a keeper's `vault.roll`). Used by the keeper and scripts.
 */
import {
  Address,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { parseError, type ContractName } from "./errors.js";

export interface InvokeOptions {
  server: rpc.Server;
  networkPassphrase: string;
  source: Keypair;
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  /** Keys for every non-source address that must authorize. */
  authSigners?: Keypair[];
  contract?: ContractName;
  /** Ledgers the signed entries stay valid. */
  authValidLedgers?: number;
}

export async function invokeWithAuth(o: InvokeOptions): Promise<unknown> {
  const { server, networkPassphrase: passphrase } = o;
  const build = async (op: xdr.Operation) =>
    new TransactionBuilder(await server.getAccount(o.source.publicKey()), { fee: "1000000", networkPassphrase: passphrase })
      .addOperation(op)
      .setTimeout(60)
      .build();
  const call = new Contract(o.contractId).call(o.method, ...o.args);

  try {
    const draft = await build(call);
    const rec = await server.simulateTransaction(draft, undefined, "record_allow_nonroot");
    if (rpc.Api.isSimulationError(rec)) throw new Error(rec.error);

    const until = (await server.getLatestLedger()).sequence + (o.authValidLedgers ?? 60);
    const auth = await Promise.all(
      (rec.result?.auth ?? []).map(async (entry) => {
        const addr = addressCredentials(entry);
        if (!addr) return entry; // source-account credentials: covered by the tx signature
        const who = Address.fromScAddress(addr.address).toString();
        const kp = o.authSigners?.find((k) => k.publicKey() === who);
        if (!kp) throw new Error(`no signer for ${who}`);
        return authorizeEntry(entry, kp, until, passphrase);
      }),
    );

    const func = (draft.operations[0] as Operation.InvokeHostFunction).func;
    const tx = await build(Operation.invokeHostFunction({ func, auth }));
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
    const prepared = rpc.assembleTransaction(tx, sim).build();
    prepared.sign(o.source);

    const sent = await server.sendTransaction(prepared);
    if (sent.status === "ERROR") throw new Error(`send failed: ${sent.errorResult?.toXDR("base64")}`);
    const done = await server.pollTransaction(sent.hash, { attempts: 30 });
    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`transaction ${sent.hash} ${done.status}`);
    return done.returnValue ? scValToNative(done.returnValue) : undefined;
  } catch (e) {
    throw parseError(e, o.contract);
  }
}

/**
 * The address credentials of an auth entry, whichever credential version the
 * network returned (protocol 26 simulations return ADDRESS_V2).
 */
function addressCredentials(entry: xdr.SorobanAuthorizationEntry): { address: xdr.ScAddress } | undefined {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const c = entry.credentials as any;
  switch (c.type) {
    case "sorobanCredentialsAddress":
      return c.address;
    case "sorobanCredentialsAddressV2":
      return c.addressV2;
    case "sorobanCredentialsAddressWithDelegates":
      return c.addressWithDelegates.addressCredentials;
    default:
      return undefined;
  }
}
