import type { Deployment } from "@kairos/sdk";
import testnet from "../../../../deployments/testnet.json";

export const deployment = testnet as unknown as Deployment;
export const RELAY = (import.meta.env.VITE_RELAY_URL as string | undefined) ?? deployment.relayUrl;

export const explorer = (kind: "contract" | "account" | "tx", id: string) =>
  `https://stellar.expert/explorer/testnet/${kind}/${id}`;
