import { Keypair } from "@stellar/stellar-sdk";
import { basicNodeSigner } from "@stellar/stellar-sdk/contract";
import type { SignAuthEntry, SignTransaction } from "@stellar/stellar-sdk/contract";

/** Anything that can sign for one Stellar address: a wallet, a server key, a burner. */
export interface Signer {
  address: string;
  signTransaction: SignTransaction;
  signAuthEntry?: SignAuthEntry;
}

export function keypairSigner(keypair: Keypair, networkPassphrase: string): Signer {
  const basic = basicNodeSigner(keypair, networkPassphrase);
  return { address: keypair.publicKey(), signTransaction: basic.signTransaction, signAuthEntry: basic.signAuthEntry };
}
