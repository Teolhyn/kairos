/** Wallet connections: Stellar Wallets Kit (Freighter, xBull, Lobstr, …) or a local burner key. */
import { keypairSigner, type Signer } from "@kairos/sdk";
import { Keypair } from "@stellar/stellar-sdk";

export type WalletKind = "kit" | "burner";

export interface StoredWallet {
  kind: WalletKind;
  address: string;
  walletId?: string;
}

const STORAGE_KEY = "kairos:wallet";
const BURNER_KEY = "kairos:burner";

export function loadStoredWallet(): StoredWallet | undefined {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as StoredWallet) : undefined;
  } catch {
    return undefined;
  }
}

export function storeWallet(w: StoredWallet | undefined) {
  if (w) localStorage.setItem(STORAGE_KEY, JSON.stringify(w));
  else localStorage.removeItem(STORAGE_KEY);
}

let kitPromise: Promise<typeof import("@creit.tech/stellar-wallets-kit/sdk").StellarWalletsKit> | undefined;

function loadKit(networkPassphrase: string, selectedWalletId?: string) {
  kitPromise ??= (async () => {
    const [{ StellarWalletsKit }, { defaultModules }] = await Promise.all([
      import("@creit.tech/stellar-wallets-kit/sdk"),
      import("@creit.tech/stellar-wallets-kit/modules/utils"),
    ]);
    StellarWalletsKit.init({ modules: defaultModules(), network: networkPassphrase as never, selectedWalletId });
    return StellarWalletsKit;
  })();
  return kitPromise;
}

export async function connectKit(networkPassphrase: string): Promise<StoredWallet> {
  const kit = await loadKit(networkPassphrase);
  const { address } = await kit.authModal();
  let walletId: string | undefined;
  try {
    walletId = kit.selectedModule.productId;
  } catch {
    /* no module id */
  }
  return { kind: "kit", address, walletId };
}

function kitSigner(wallet: StoredWallet, networkPassphrase: string): Signer {
  const kit = async () => {
    const k = await loadKit(networkPassphrase, wallet.walletId);
    if (wallet.walletId) {
      try {
        k.setWallet(wallet.walletId);
      } catch {
        /* already selected */
      }
    }
    return k;
  };
  return {
    address: wallet.address,
    signTransaction: async (xdr, opts) =>
      (await kit()).signTransaction(xdr, { networkPassphrase: opts?.networkPassphrase ?? networkPassphrase, address: wallet.address }),
    signAuthEntry: async (entry, opts) =>
      (await kit()).signAuthEntry(entry, { networkPassphrase: opts?.networkPassphrase ?? networkPassphrase, address: wallet.address }),
  };
}

export function burnerKeypair(): Keypair {
  const existing = localStorage.getItem(BURNER_KEY);
  if (existing) return Keypair.fromSecret(existing);
  const kp = Keypair.random();
  localStorage.setItem(BURNER_KEY, kp.secret());
  return kp;
}

export function signerFor(wallet: StoredWallet, networkPassphrase: string): Signer {
  return wallet.kind === "burner" ? keypairSigner(burnerKeypair(), networkPassphrase) : kitSigner(wallet, networkPassphrase);
}

export async function disconnectKit(networkPassphrase: string) {
  if (!kitPromise) return;
  try {
    await (await loadKit(networkPassphrase)).disconnect();
  } catch {
    /* ignore */
  }
}
