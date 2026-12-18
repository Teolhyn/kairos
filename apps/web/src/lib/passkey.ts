/**
 * Passkey smart wallets: an OpenZeppelin smart account whose signer is a
 * passkey (Face ID, Touch ID, a security key). The wallet is a contract, so it
 * needs no XLM and no trustlines; the relay's `/sponsor` pays every fee.
 * The kit is loaded on first use, so it costs nothing until then.
 */
import type { SmartSigner } from "@kairos/sdk";
import type { SmartAccountKit } from "smart-account-kit";
import { RELAY, deployment } from "./deployment";
import { relay } from "./relay";

/** Passkeys need a wallet contract to deploy and a sponsor to pay for it. */
export const passkeysEnabled = !!deployment.passkey && !!deployment.accounts.sponsor;

let kitPromise: Promise<SmartAccountKit> | undefined;

function loadKit(): Promise<SmartAccountKit> {
  const config = deployment.passkey;
  if (!config) throw new Error("passkey wallets are not configured for this deployment");
  kitPromise ??= import("smart-account-kit").then(
    ({ SmartAccountKit, IndexedDBStorage }) =>
      new SmartAccountKit({
        rpcUrl: deployment.rpcUrl,
        networkPassphrase: deployment.networkPassphrase,
        accountWasmHash: config.walletWasmHash,
        webauthnVerifierAddress: config.webauthnVerifier,
        // The kit sends wallet deployments here; Kairos calls go through `passkeySigner`.
        relayerUrl: `${RELAY}/sponsor`,
        // A passkey finds its wallet on a new device through the relay (see relay wallets.ts).
        indexerUrl: `${RELAY}/wallets`,
        storage: new IndexedDBStorage(),
        rpName: "Kairos",
      }),
  );
  return kitPromise;
}

/** Registers a new passkey and deploys its wallet. Returns the wallet address. */
export async function createPasskeyWallet(): Promise<string> {
  const kit = await loadKit();
  const created = await kit.createWallet("Kairos", "Kairos wallet", { autoSubmit: true });
  if (created.submitResult && !created.submitResult.success) throw created.submitResult.error;
  return created.contractId;
}

/** Asks for an existing passkey and finds its wallet. Returns the wallet address. */
export async function connectPasskeyWallet(): Promise<string> {
  const kit = await loadKit();
  const connected = await kit.connectWallet({ prompt: true });
  if (!connected) throw new Error("no Kairos wallet found for that passkey");
  return connected.contractId;
}

export async function disconnectPasskeyWallet() {
  if (kitPromise) await (await kitPromise).disconnect();
}

/** Signs as the wallet at `address` and has the relay submit. */
export function passkeySigner(address: string): SmartSigner {
  return {
    address,
    authorize: async (tx) => {
      const kit = await loadKit();
      // After a reload the session restores silently; once it expires, ask for the passkey again.
      if (!kit.isConnected && !(await kit.connectWallet())) await kit.connectWallet({ prompt: true });
      if (kit.contractId !== address) throw new Error("this passkey belongs to another wallet; reconnect");
      await kit.sign(tx);
    },
    sponsor: relay.sponsor,
  };
}
