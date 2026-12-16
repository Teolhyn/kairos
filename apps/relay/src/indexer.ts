/**
 * Fill indexer: follows order book `trade`, RFQ `quote_filled` and vault
 * auction `sold` events and turns them into per-account fills, persisted to
 * `data/fills-<network>.json`. Entry prices are derived from these fills
 * (see costbasis.ts). Vault sales are also kept as-is for the auction chart.
 *
 * Order book trades carry price and size in the event. RFQ events carry only
 * the net premium, so the legs come from the transaction's own `quote`
 * argument. RFQ fills paid in a token other than USDC are skipped. Vault
 * sales of covered calls are paid in the underlying: their USD entry price
 * uses the spot at indexing time and is marked approximate.
 */
import { toNumber } from "@kairos/sdk";
import { Address, TransactionBuilder, scValToNative, type xdr } from "@stellar/stellar-sdk";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { entriesFor, splitPremium, type Entry, type Fill } from "./costbasis.js";
import { deployment, log, server } from "./env.js";
import { fairValue, getSeries, spotOf } from "./market.js";

const DIR = resolve(import.meta.dirname, "../data");
const FILE = resolve(DIR, `fills-${deployment.network}.json`);
const USDC = deployment.assets.USDC.contract;
const PAGE = 200;

/** One fill of a vault auction, in the vault's own units. */
export interface Sale {
  id: string;
  vault: string;
  round: number;
  buyer: string;
  /** Options bought. */
  amount: number;
  /** Price per option in the vault asset. */
  price: number;
  ts: number;
}

interface State {
  cursor?: string;
  startLedger?: number;
  fills: Fill[];
  sales?: Sale[];
}

const state: State = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf8")) as State) : { fills: [] };
state.sales ??= [];
const vaults = new Map(deployment.vaults.map((v) => [v.id, v]));
const seen = new Set(state.fills.map((f) => f.id));

function save() {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(FILE, JSON.stringify(state));
}

function add(f: Fill) {
  if (seen.has(f.id)) return;
  seen.add(f.id);
  state.fills.push(f);
}

const native = (v: xdr.ScVal) => scValToNative(v) as unknown;

function onTrade(id: string, ts: number, topic: xdr.ScVal[], data: Record<string, unknown>) {
  const seriesId = Number(native(topic[1]));
  const maker = String(native(topic[2]));
  const taker = String(native(topic[3]));
  const takerBuys = Number(data.taker_side) === 0;
  const size = toNumber(BigInt(data.size as bigint));
  const price = toNumber(BigInt(data.price as bigint));
  add({ id: `${id}:t`, account: taker, seriesId, qty: takerBuys ? size : -size, price, ts, source: "book" });
  add({ id: `${id}:m`, account: maker, seriesId, qty: takerBuys ? -size : size, price, ts, source: "book" });
}

interface QuoteArg {
  legs: { series_id: number; amount: bigint; taker_buys: boolean }[];
}

/** Finds the `quote` argument of the invocation (rfq.execute or vault.roll). */
async function quoteOf(txHash: string): Promise<QuoteArg | undefined> {
  const tx = await server.getTransaction(txHash);
  if (tx.status !== "SUCCESS") return undefined;
  const env = TransactionBuilder.fromXDR(tx.envelopeXdr.toXDR("base64"), deployment.networkPassphrase);
  const op = ("innerTransaction" in env ? env.innerTransaction : env).operations[0] as { func?: xdr.HostFunction };
  const func = op.func;
  if (!func || func.type !== "hostFunctionTypeInvokeContract") return undefined;
  for (const arg of func.invokeContract.args) {
    const v = native(arg) as Partial<QuoteArg> | undefined;
    if (v && typeof v === "object" && Array.isArray(v.legs)) return v as QuoteArg;
  }
  return undefined;
}

async function onQuoteFilled(id: string, ts: number, txHash: string, topic: xdr.ScVal[], data: Record<string, unknown>) {
  if (String(data.premium_token) !== USDC) return; // vault rolls are paid in the underlying
  const maker = String(native(topic[1]));
  const taker = String(native(topic[2]));
  const q = await quoteOf(txHash);
  if (!q) return log("indexer", `quote legs unavailable for ${txHash.slice(0, 8)}…`);
  const amounts = q.legs.map((l) => toNumber(BigInt(l.amount)));
  const dirs = q.legs.map((l) => (l.taker_buys ? 1 : -1));
  const fair = q.legs.map((l) => {
    const s = getSeries().find((x) => x.id === Number(l.series_id));
    const spot = s && spotOf(s.underlying);
    return s && spot ? fairValue(s, spot).price : 0;
  });
  const { prices, approx } = splitPremium(toNumber(BigInt(data.premium as bigint)), amounts, dirs, fair);
  q.legs.forEach((l, i) => {
    const qty = amounts[i] * dirs[i];
    const seriesId = Number(l.series_id);
    add({ id: `${id}:${i}:t`, account: taker, seriesId, qty, price: prices[i], ts, source: "rfq", approx });
    add({ id: `${id}:${i}:m`, account: maker, seriesId, qty: -qty, price: prices[i], ts, source: "rfq", approx });
  });
}

function onSold(id: string, ts: number, vaultId: string, topic: xdr.ScVal[], data: Record<string, unknown>) {
  const v = vaults.get(vaultId);
  if (!v || state.sales!.some((x) => x.id === id)) return;
  const round = Number(native(topic[1]));
  const buyer = String(native(topic[2]));
  const amount = toNumber(BigInt(data.amount as bigint));
  const price = toNumber(BigInt(data.price as bigint));
  state.sales!.push({ id, vault: vaultId, round, buyer, amount, price, ts });
  const seriesId = Number(data.series_id);
  const usd = v.asset === "USDC" ? price : price * (spotOf(v.underlying) ?? 0);
  add({ id: `${id}:v`, account: buyer, seriesId, qty: amount, price: usd, ts, source: "vault", approx: v.asset !== "USDC" });
}

/** Sales of a vault's round, oldest first. */
export function salesOf(vault: string, round: number): Sale[] {
  return state.sales!.filter((x) => x.vault === vault && x.round === round).sort((a, b) => a.ts - b.ts);
}

/** Ledger sequence encoded in an event cursor (a TOID: ledger in the high 32 bits). */
const cursorLedger = (cursor: string) => Number(BigInt(cursor.split("-")[0]) >> 32n);

/** One pass: pages through new events since the saved cursor. */
export async function indexFills() {
  if (!state.cursor && !state.startLedger) {
    const latest = await server.getLatestLedger();
    state.startLedger = Math.max(latest.sequence - 120_000, 1); // RPC keeps ~7 days of events
  }
  const filters = [{ type: "contract" as const, contractIds: [deployment.contracts.orderbook, deployment.contracts.rfq] }];
  // RPC takes at most 5 contracts per filter.
  const vaultIds = deployment.vaults.map((v) => v.id);
  for (let i = 0; i < vaultIds.length; i += 5) filters.push({ type: "contract" as const, contractIds: vaultIds.slice(i, i + 5) });
  let added = 0;
  for (let page = 0; page < 50; page++) {
    const res = state.cursor
      ? await server.getEvents({ filters, cursor: state.cursor, limit: PAGE })
      : await server.getEvents({ filters, startLedger: Math.max(state.startLedger!, (await server.getHealth()).oldestLedger), limit: PAGE });
    const before = state.fills.length;
    for (const e of res.events) {
      const name = String(native(e.topic[0]));
      const ts = Math.floor(new Date(e.ledgerClosedAt).getTime() / 1000);
      const data = native(e.value) as Record<string, unknown>;
      if (name === "trade") onTrade(e.id, ts, e.topic, data);
      else if (name === "quote_filled") await onQuoteFilled(e.id, ts, e.txHash, e.topic, data);
      else if (name === "sold" && e.contractId) onSold(e.id, ts, e.contractId.contractId(), e.topic, data);
    }
    added += state.fills.length - before;
    state.cursor = res.cursor;
    // RPC scans a bounded ledger window per call, so an empty page does not
    // mean "caught up": keep going until the cursor reaches the latest ledger.
    if (res.events.length < PAGE && cursorLedger(res.cursor) >= res.latestLedger) break;
  }
  save();
  if (added) log("indexer", `recorded ${added} fill(s)`);
}

export function entries(account: string): Record<number, Entry> {
  // Validate early so bad input is a 400, not an empty 200.
  Address.fromString(account);
  return entriesFor(state.fills, account);
}

