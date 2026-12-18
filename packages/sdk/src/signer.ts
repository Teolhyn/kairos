import { Keypair } from "@stellar/stellar-sdk";
import { basicNodeSigner } from "@stellar/stellar-sdk/contract";
import type { AssembledTransaction, SignAuthEntry, SignTransaction } from "@stellar/stellar-sdk/contract";

/** Anything that can sign for one Stellar account (`G…`): a wallet, a server key. */
export interface Signer {
  address: string;
  signTransaction: SignTransaction;
  signAuthEntry?: SignAuthEntry;
}

/**
 * A contract account (`C…`), such as a passkey smart wallet. A contract cannot
 * be a transaction's source, so it signs only its own authorization entries;
 * a sponsor then builds, pays for and submits the transaction.
 */
export interface SmartSigner {
  address: string;
  /** Signs this account's authorization entries in `tx`, in place. */
  authorize(tx: AssembledTransaction<unknown>): Promise<void>;
  /** Hands the signed call to the sponsor and waits for it to land. */
  sponsor(call: SponsoredCall): Promise<SponsoredResult>;
}

/** A contract call without a transaction around it: base64 `HostFunction` and `SorobanAuthorizationEntry`s. */
export interface SponsoredCall {
  func: string;
  auth: string[];
}

export interface SponsoredResult {
  hash: string;
  /** The contract call's return value, base64 `ScVal`. */
  returnValue?: string;
}

export type AnySigner = Signer | SmartSigner;

export const isSmartSigner = (s: AnySigner): s is SmartSigner => "authorize" in s;

export function keypairSigner(keypair: Keypair, networkPassphrase: string): Signer {
  const basic = basicNodeSigner(keypair, networkPassphrase);
  return { address: keypair.publicKey(), signTransaction: basic.signTransaction, signAuthEntry: basic.signAuthEntry };
}
