import type { KairosClient, Series } from "@kairos/sdk";
import { describe, expect, it, vi } from "vitest";
import { BookQuoter, DEFAULT_QUOTER } from "../src/book-quoter.js";

const expiry = Math.floor(Date.now() / 1000) + 86_400;
const call = { id: 1, underlying: "XLM", kind: 0, strike: 1_000_000n, strike2: 0n, expiry, collateralToken: "" } as unknown as Series;
const expired = { ...call, id: 2, expiry: expiry - 2 * 86_400 } as Series;

function setup(xlm: number) {
  const calls: string[] = [];
  const track = (name: string, result: unknown = {}) => vi.fn(async () => (calls.push(name), result));
  const client = {
    deployment: { networkPassphrase: "" }, // no friendbot: never tops up
    server: { getAccountEntry: async () => ({ balance: BigInt(xlm * 1e7) }) },
    userOrders: async () => [],
    positions: async () => [{ series_id: 2, long: 0n, short: 10n }],
    settlement: async () => ({ price: 1n }),
    settleShort: track("settleShort"),
    placeOrder: track("bid", { order_id: 1n }),
    sellToOpen: track("ask", { order_id: 2n }),
  } as unknown as KairosClient;
  const logs: string[] = [];
  const market = { series: () => [call, expired], spot: () => 0.11, fair: () => ({ price: 0.012, delta: 0.8 }) };
  const q = new BookQuoter("m", client, "GTEST", { ...DEFAULT_QUOTER, underlyings: ["XLM"], size: { XLM: 1_000 } }, market, (m) => logs.push(m));
  return { q, calls, logs };
}

describe("BookQuoter.turn", () => {
  it("frees expired collateral before it quotes", async () => {
    const { q, calls } = setup(5_000);
    await q.turn(1);
    expect(calls).toEqual(["settleShort", "bid", "ask"]);
  });

  it("does not lock the XLM it needs for fees", async () => {
    const { q, calls } = setup(1_999);
    await q.turn(1);
    expect(calls).toEqual(["settleShort", "bid"]);
  });

  it("warns when XLM runs low and there is no friendbot", async () => {
    const { q, logs } = setup(100);
    await q.turn(1);
    expect(logs.some((l) => l.includes("LOW ON XLM"))).toBe(true);
  });
});
