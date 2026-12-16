import type { Deployment } from "@kairos/sdk";

// Every deployment file; VITE_NETWORK picks one (default `testnet`). A second
// file such as `testnet-auction` shares the first's core under other vaults.
const files = import.meta.glob<Deployment>("../../../../deployments/*.json", { eager: true, import: "default" });
const NETWORK = (import.meta.env.VITE_NETWORK as string | undefined) ?? "testnet";
const file = Object.entries(files).find(([path]) => path.endsWith(`/${NETWORK}.json`))?.[1];
if (!file) throw new Error(`deployments/${NETWORK}.json not found`);

export const deployment = file;
export const RELAY = (import.meta.env.VITE_RELAY_URL as string | undefined) ?? deployment.relayUrl;
/** The faucet lives on the original relay when this deployment shares its core. */
export const FAUCET = deployment.faucetUrl ?? RELAY;

export const explorer = (kind: "contract" | "account" | "tx", id: string) =>
  `https://stellar.expert/explorer/testnet/${kind}/${id}`;
