/**
 * End-to-end check against the live testnet deployment. Run it with the relay up (`pnpm dev`)
 * and use `pnpm e2e:testnet`.
 *
 *   1. Order book: alice lifts the maker's ask on an XLM call. Treasury USDC grows by exactly the taker fee.
 *   2. RFQ: alice buys a BTC call spread through the relay (taker simulates, maker co-signs, taker submits).
 *      Treasury USDC grows by exactly the quoted fee.
 *   3. Vault: alice deposits XLM into the covered-call vault, the vault bot starts its auction, and alice
 *      buys part of the round. Treasury XLM grows by exactly her taker fee plus the vault's performance fee.
 *   4. Settlement: the keeper lists a 10-minute ITM put; alice writes it to herself, it settles against
 *      Reflector, she redeems the long and settles the short. Treasury grows by exactly the settlement fee.
 *   5. Smart wallet: a new smart account (an Ed25519 key standing in for a passkey) gets test funds,
 *      then repeats 1 and 2. It holds no XLM for fees: the relay sponsors every transaction.
 */
import {
  KairosClient,
  OptionKind,
  Side,
  TimeInForce,
  fee as feeOf,
  fromUnits,
  keypairSigner,
  prepareFill,
  submitFill,
  toNumber,
  toUnits,
  type QuoteResponse,
} from "@kairos/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { deployment, keeper, reader, sleep } from "./env.js";
import { deployTestWallet } from "./test-wallet.js";

const RELAY = process.env.RELAY_URL ?? deployment.relayUrl;
const FAUCET = process.env.FAUCET_URL ?? deployment.faucetUrl ?? RELAY;
const aliceKey = process.env.ALICE_SECRET;
if (!aliceKey) throw new Error("ALICE_SECRET missing: run pnpm setup:testnet");
const aliceKp = Keypair.fromSecret(aliceKey);
const alice = new KairosClient(deployment, keypairSigner(aliceKp, deployment.networkPassphrase));
const me = alice.signer!.address;
const USDC = deployment.assets.USDC.contract;
const XLM = deployment.assets.XLM.contract;
const treasury = async (token: string) => reader.tokenBalance(token, (await reader.fees()).treasury);

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`${ok ? "  ✓" : "  ✗"} ${label}${detail ? `: ${detail}` : ""}`);
  if (!ok) failures++;
}

async function post<T>(path: string, body: unknown, base = RELAY): Promise<T> {
  const res = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) throw new Error(`${path}: ${json.error}`);
  return json as T;
}

async function waitFor<T>(label: string, fn: () => Promise<T | undefined>, timeoutS: number, everyS = 10): Promise<T> {
  const end = Date.now() + timeoutS * 1000;
  for (;;) {
    // Contract `Option::None` decodes to null: not ready either.
    const v = await fn().catch(() => undefined);
    if (v !== undefined && v !== null) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await sleep(everyS * 1000);
  }
}

async function bookTrade(client = alice) {
  if (client === alice) console.log("\n1. Order book");
  const now = Date.now() / 1000;
  const series = (await reader.listSeries()).filter((s) => s.underlying === "XLM" && s.kind === OptionKind.Call && s.expiry > now + 3600);
  const withAsk = [];
  for (const s of series) {
    const top = await reader.top(s.id);
    if (BigInt(top.ask) > 0n && BigInt(top.ask_size) >= toUnits(10)) withAsk.push({ s, ask: BigInt(top.ask) });
    if (withAsk.length) break;
  }
  if (!withAsk.length) return check("maker ask resting on an XLM call", false, "none found: is the relay's maker running?");
  const { s, ask } = withAsk[0];
  const size = toUnits(10);
  const before = await treasury(USDC);
  const r = await client.placeOrder(s.id, Side.Buy, ask, size, TimeInForce.Ioc);
  const after = await treasury(USDC);
  const expectedFee = feeOf((ask * size) / 10_000_000n, 30);
  check(`bought ${fromUnits(r.filled)} of series ${s.id} @ ${fromUnits(ask)}`, BigInt(r.filled) === size);
  check("treasury received the taker fee", after - before === BigInt(r.fee), `${fromUnits(after - before)} USDC (expected ≈ ${fromUnits(expectedFee)})`);
}

async function rfqSpread(client = alice) {
  if (client === alice) console.log("\n2. RFQ");
  const me = client.signer!.address;
  const now = Date.now() / 1000;
  const s = (await reader.listSeries()).find((x) => x.underlying === "BTC" && x.kind === OptionKind.CallSpread && x.expiry > now + 3600);
  if (!s) return check("BTC call spread listed", false);
  const amount = toUnits("0.05");
  const q = await post<QuoteResponse>("/rfq/quote", { taker: me, legs: [{ seriesId: s.id, amount: amount.toString(), side: "buy" }] });
  console.log(`    quote ${q.quote.id}: ${fromUnits(BigInt(q.quote.premium))} USDC, fee ${fromUnits(BigInt(q.fee))}`);
  const longBefore = await reader.positions(me).then((p) => BigInt(p.find((x) => x.series_id === s.id)?.long ?? 0n));
  const before = await treasury(USDC);
  const json = await prepareFill(client, q.quote);
  const { tx } = await post<{ tx: string }>("/rfq/sign", { quoteId: q.quote.id, tx: json });
  const paid = await submitFill(client, json, tx, q.quote);
  const after = await treasury(USDC);
  const longAfter = await reader.positions(me).then((p) => BigInt(p.find((x) => x.series_id === s.id)?.long ?? 0n));
  check("taker received the spread", longAfter - longBefore === amount, `${fromUnits(longAfter - longBefore)} of series ${s.id}`);
  check("treasury received the RFQ fee", after - before === BigInt(q.fee) && paid === BigInt(q.fee), `${fromUnits(after - before)} USDC`);
  try {
    await submitFill(client, json, tx, q.quote);
    check("replaying the quote fails", false);
  } catch {
    check("replaying the quote fails", true);
  }
}

async function vaultRound() {
  console.log("\n3. Vault");
  const v = deployment.vaults.find((x) => x.asset === "XLM")!;
  const info = await reader.vaultInfo(v.id);
  if (info.round_active) {
    check(`${v.name} already has a live round`, true, "deposit would queue; skipping");
    return;
  }
  const amount = toUnits(500);
  const pos0 = await reader.vaultPosition(v.id, me);
  await alice.vaultDeposit(v.id, amount);
  const pos1 = await reader.vaultPosition(v.id, me);
  check("deposit minted shares immediately (idle vault)", BigInt(pos1.shares) > BigInt(pos0.shares), `${fromUnits(BigInt(pos1.shares) - BigInt(pos0.shares))} shares`);
  console.log("    waiting for the vault bot to start the auction (≤ 3 min)…");
  const round = await waitFor("auction start", async () => ((await reader.vaultInfo(v.id)).round_active ? reader.vaultRound(v.id) : undefined), 180);
  check(`round #${round!.index} offers ${fromUnits(BigInt(round!.size))} calls @ strike ${fromUnits(BigInt(round!.strike))}`, BigInt(round!.size) > 0n);
  await buyFromAuction(v.id);
}

async function buyFromAuction(vaultId: string) {
  const a = await reader.vaultAuction(vaultId);
  if (!a || Number(a.guard) !== 0) return check("auction is selling", false, `guard ${a?.guard}`);
  const amount = BigInt(a.min_fill) < BigInt(a.remaining) ? BigInt(a.min_fill) : BigInt(a.remaining);
  const round0 = (await reader.vaultRound(vaultId))!;
  const long0 = BigInt(await reader.read(reader.core.long_balance({ series_id: round0.series_id, holder: me }), "core"));
  const feeBefore = await treasury(XLM);
  // The simulated price; it only falls before the transaction lands.
  const cost = BigInt(await alice.vaultBuy(vaultId, amount, BigInt(a.price)));
  const fees = await reader.fees();
  const expected = feeOf(cost, Number(fees.taker_bps)) + feeOf(cost, Number(fees.vault_performance_bps));
  const long1 = BigInt(await reader.read(reader.core.long_balance({ series_id: round0.series_id, holder: me }), "core"));
  check(`bought ${fromUnits(amount)} calls for ${fromUnits(cost)} XLM`, long1 - long0 === amount);
  check("treasury received exactly the taker + performance fees", (await treasury(XLM)) - feeBefore === expected, `${fromUnits(expected)} XLM`);
}

async function settlement() {
  console.log("\n4. Settlement against Reflector");
  const amount = toUnits(100);
  let id: number;
  let strike: bigint;
  let expiry: bigint;
  if (process.env.E2E_SERIES) {
    // Resume a run: a put alice already wrote to herself.
    id = Number(process.env.E2E_SERIES);
    const s = (await reader.listSeries()).find((x) => x.id === id)!;
    strike = s.strike;
    expiry = BigInt(s.expiry);
    console.log(`    resuming series ${id}`);
  } else {
    const spot = toNumber(await reader.spot("XLM"));
    strike = toUnits((Math.round(spot * 1.1 * 1e4) / 1e4).toFixed(4)); // ITM put
    expiry = BigInt(Math.ceil(Date.now() / 1000 / 300) * 300 + 600); // on a Reflector bucket, ~10-15 min out
    id = Number(
      await keeper.send(keeper.core.create_series({ caller: keeper.signer!.address, underlying: "XLM", kind: OptionKind.Put, strike, strike2: 0n, expiry }), "core"),
    );
    console.log(`    listed series ${id}: XLM put @ ${fromUnits(strike)}, expiry ${new Date(Number(expiry) * 1000).toISOString()}`);
    await alice.write(id, amount);
  }
  const held = (await reader.positions(me)).find((p) => p.series_id === id);
  if (!held || BigInt(held.long) !== amount || BigInt(held.short) !== amount) throw new Error(`series ${id}: expected ${fromUnits(amount)} long and short`);
  const usdcBefore = await alice.tokenBalance(USDC, me);
  console.log("    waiting for expiry and the oracle price (≤ 40 min)…");
  await waitFor("expiry", async () => (Date.now() / 1000 > Number(expiry) + 5 ? true : undefined), 1200, 15);
  const st = await waitFor(
    "settlement",
    async () => {
      const cur = await reader.settlement(id).catch(() => undefined);
      if (cur) return cur;
      // Permissionless; the keeper may beat us to it. Reflector publishes the bucket a little late.
      await alice.settleSeries(id).catch((e) => console.log(`    settle not ready yet: ${(e as Error).message}`));
      return reader.settlement(id).catch(() => undefined);
    },
    1800,
    30,
  );
  const price = BigInt(st.price);
  const payout = ((strike - price > 0n ? strike - price : 0n) * amount) / 10_000_000n;
  const settleFee = feeOf(payout, 10);
  const before = await treasury(USDC);
  await alice.redeem(id);
  await alice.settleShort(id);
  const after = await treasury(USDC);
  const usdcAfter = await alice.tokenBalance(USDC, me);
  check(`settled at ${fromUnits(price)} (manual: ${st.manual})`, !st.manual);
  check("treasury received the settlement fee", after - before === settleFee, `${fromUnits(after - before)} USDC on a ${fromUnits(payout)} payout`);
  check("writer + holder got back collateral minus the fee", usdcBefore + fromCollateral(strike, amount) - settleFee === usdcAfter, `${fromUnits(usdcAfter - usdcBefore)} USDC`);
}

async function smartWallet() {
  console.log("\n5. Smart wallet, fees sponsored by the relay");
  const wallet = await deployTestWallet(aliceKp, RELAY);
  check("deployed a smart account", true, wallet.address);
  await post("/faucet", { address: wallet.address }, FAUCET);
  const client = new KairosClient(deployment, wallet);
  const usdc = await client.tokenBalance(USDC, wallet.address);
  check("faucet paid the wallet without trustlines", usdc > 0n, `${fromUnits(usdc)} USDC`);
  console.log("    order book:");
  await bookTrade(client);
  console.log("    RFQ:");
  await rfqSpread(client);
}

const fromCollateral = (strike: bigint, amount: bigint) => (strike * amount + 9_999_999n) / 10_000_000n;

const steps: Record<string, () => Promise<void>> = {
  book: () => bookTrade(),
  rfq: () => rfqSpread(),
  vault: vaultRound,
  settle: settlement,
  smart: smartWallet,
};
const only = process.argv.slice(2).filter((a) => a in steps);
for (const [name, fn] of Object.entries(steps)) {
  if (only.length && !only.includes(name)) continue;
  try {
    await fn();
  } catch (e) {
    check(`${name} threw`, false, (e as Error).message);
  }
}
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
