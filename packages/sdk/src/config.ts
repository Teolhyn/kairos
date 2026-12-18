/** Shape of `deployments/<network>.json`, written by `pnpm setup:testnet`. */
export interface AssetInfo {
  code: string;
  /** SAC / SEP-41 contract id. */
  contract: string;
  /** Classic issuer (absent for native XLM). */
  issuer?: string;
  decimals: number;
  native?: boolean;
}

export interface VaultInfoConfig {
  id: string;
  name: string;
  underlying: string;
  /** "call" = covered call, "put" = cash-secured put. */
  strategy: "call" | "put";
  /** Asset code of the vault's collateral (e.g. "XLM", "USDC"). */
  asset: string;
}

export interface Deployment {
  network: string;
  rpcUrl: string;
  networkPassphrase: string;
  friendbotUrl?: string;
  /** Base URL of the RFQ relay / faucet service. */
  relayUrl: string;
  /** Faucet service, when it is not the relay (a second deployment sharing one testnet core). */
  faucetUrl?: string;
  contracts: {
    core: string;
    orderbook: string;
    rfq: string;
  };
  oracle: { kind: "reflector" | "mock"; address: string };
  assets: Record<string, AssetInfo>;
  underlyings: string[];
  vaults: VaultInfoConfig[];
  /** `sponsor` pays for and submits smart-wallet transactions (the relay's `/sponsor`). */
  accounts: { admin: string; keeper: string; maker: string; issuer: string; sponsor?: string };
  /** Passkey smart wallets (OpenZeppelin smart accounts): the account code new wallets deploy, and the passkey verifier. */
  passkey?: { walletWasmHash: string; webauthnVerifier: string };
  /** Contracts replaced by a redeploy; the relay drains its own orders from them. */
  retired?: { orderbook?: string[] };
}

export const SECONDS_PER_LEDGER = 5;
