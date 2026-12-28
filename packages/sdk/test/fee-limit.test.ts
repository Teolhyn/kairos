import { describe, expect, it, vi } from "vitest";
import { FeeTooHighError, KairosClient } from "../src/client.js";
import type { Deployment } from "../src/config.js";

const deployment = { rpcUrl: "https://example.com", networkPassphrase: "x", contracts: { core: "", orderbook: "", rfq: "" } } as unknown as Deployment;

function setup(feeXlm: number, maxFee?: number) {
  const client = Object.assign(Object.create(KairosClient.prototype), { deployment, signer: { address: "G" }, maxFee }) as KairosClient;
  const signAndSend = vi.fn(async () => ({ result: 7 }));
  return { signAndSend, run: () => client.submit({ built: { fee: String(feeXlm * 1e7) }, signAndSend } as never) };
}

describe("KairosClient.maxFee", () => {
  it("does not send a transaction that costs too much", async () => {
    const { run, signAndSend } = setup(35, 1);
    await expect(run()).rejects.toThrow(FeeTooHighError);
    expect(signAndSend).not.toHaveBeenCalled();
  });
  it("sends normal ones, and any when there is no limit", async () => {
    await expect(setup(0.4, 1).run()).resolves.toBe(7);
    await expect(setup(35).run()).resolves.toBe(7);
  });
});
