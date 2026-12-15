/**
 * Demo market maker.
 *
 * - **RFQ**: prices any 1–4 leg request at fair value ± half a 4% spread,
 *   returns a firm 45-second quote, and later signs the maker's
 *   authorization for exactly that quote.
 * - **Book**: keeps one bid and one ask resting on every vanilla series of
 *   the nearest expiry, re-quoting when fair value drifts.
 * - **Vault bids**: the keeper asks it for a bid on each new vault round.
 */
import {
  OptionKind,
  Side,
  TimeInForce,
  fee,
  makeMarket,
  makerSign,
  toNumber,
  type QuoteJson,
  type QuoteRequest,
  type QuoteResponse,
  type Series,
} from "@kairos/sdk";
import { randomBytes } from "node:crypto";
import { deployment, log, maker, makerLock, makerSigner, reader } from "./env.js";
import { fairValue, getSeries, spotOf } from "./market.js";

const RFQ_SPREAD_BPS = 400;
const BOOK_SPREAD_BPS = 1_000;
const QUOTE_TTL = 45;
const TICK = 0.0001;
/** Resting size per series on the book, in options. */
const BOOK_SIZE: Record<string, number> = { XLM: 2_000, ETH: 2, BTC: 0.1 };

const issued = new Map<string, QuoteJson>();

const toFixed7 = (x: number) => BigInt(Math.round(x * 1e7));
const nonce = () => BigInt("0x" + randomBytes(8).toString("hex")) >> 1n;

export class QuoteError extends Error {}

/** Builds a firm quote for a taker request. */
export async function quote(req: QuoteRequest): Promise<QuoteResponse> {
  if (!req.taker || !Array.isArray(req.legs) || req.legs.length === 0 || req.legs.length > 4) {
    throw new QuoteError("1 to 4 legs required");
  }
  const now = Math.floor(Date.now() / 1000);
  const usdc = deployment.assets.USDC.contract;
  const premiumToken = req.premiumToken ?? usdc;
  if (premiumToken !== usdc) throw new QuoteError("taker quotes are in USDC");

  let premium = 0;
  const fair: number[] = [];
  const legs: QuoteJson["legs"] = [];
  for (const leg of req.legs) {
    const s = getSeries().find((x) => x.id === leg.seriesId);
    if (!s || s.expiry <= now + 60) throw new QuoteError(`series ${leg.seriesId} is not tradable`);
    const amount = BigInt(leg.amount);
    if (amount <= 0n) throw new QuoteError("amount must be positive");
    const spot = spotOf(s.underlying);
    if (!spot) throw new QuoteError(`no price for ${s.underlying}`);
    const f = fairValue(s, spot).price;
    const { bid, ask } = makeMarket(f, RFQ_SPREAD_BPS, TICK);
    const takerBuys = leg.side === "buy";
    // The taker sells longs it already holds; otherwise it writes new ones.
    const held = takerBuys ? 0n : BigInt(await reader.core.long_balance({ series_id: s.id, holder: req.taker }).then((t) => t.result));
    const units = toNumber(amount);
    premium += (takerBuys ? ask : -bid) * units;
    fair.push(f);
    legs.push({ series_id: s.id, amount: amount.toString(), taker_buys: takerBuys, open: takerBuys || held < amount });
  }
  const premiumUnits = toFixed7(premium);
  const q: QuoteJson = {
    id: nonce().toString(),
    maker: makerSigner.address,
    taker: req.taker,
    legs,
    premium_token: premiumToken,
    premium: premiumUnits.toString(),
    valid_until: now + QUOTE_TTL,
  };
  issued.set(q.id, q);
  log("rfq", `quote ${q.id} for ${req.taker.slice(0, 6)}…: ${legs.length} leg(s), premium ${toNumber(premiumUnits)}`);
  setTimeout(() => issued.delete(q.id), (QUOTE_TTL + 30) * 1000);
  const fees = await reader.fees();
  const abs = premiumUnits < 0n ? -premiumUnits : premiumUnits;
  return { quote: q, fair, fee: fee(abs, Number(fees.taker_bps)).toString() };
}

/** Signs the maker's auth entry for a quote this relay issued. */
export async function sign(quoteId: string, txJson: string): Promise<string> {
  const q = issued.get(quoteId);
  if (!q) throw new QuoteError("unknown or expired quote");
  if (q.valid_until < Date.now() / 1000) throw new QuoteError("quote expired");
  const signed = await makerSign(maker, makerSigner, txJson, q);
  issued.delete(quoteId); // one signature per quote
  log("rfq", `signed quote ${quoteId} (${q.legs.length} legs, premium ${toNumber(BigInt(q.premium))})`);
  return signed;
}

/**
 * The maker's bid for a vault round: buys `amount` options at 95% of fair
 * value, paid in the vault's asset (underlying units for covered calls).
 */
export function vaultBid(s: Series, amount: bigint, asset: "underlying" | "usdc", vault: string, minPremium: bigint): QuoteJson {
  const spot = spotOf(s.underlying);
  const perOptionUsd = fairValue(s, spot).price * 0.95;
  const perOption = asset === "underlying" ? perOptionUsd / spot : perOptionUsd;
  let premium = toFixed7(perOption * toNumber(amount));
  if (premium < minPremium) premium = minPremium;
  const token = asset === "usdc" ? deployment.assets.USDC.contract : deployment.assets[s.underlying].contract;
  return {
    id: nonce().toString(),
    maker: makerSigner.address,
    taker: vault,
    legs: [{ series_id: s.id, amount: amount.toString(), taker_buys: false, open: true }],
    premium_token: token,
    premium: (-premium).toString(),
    valid_until: Math.floor(Date.now() / 1000) + 120,
  };
}

// ---- resting book liquidity --------------------------------------------------------

interface Resting {
  bidId?: bigint;
  askId?: bigint;
  bid?: number;
  ask?: number;
}
const resting = new Map<number, Resting>();

/** Most vanilla series quoted per underlying (closest to the money); keeps us under the book's 50-orders-per-user cap. */
const MAX_QUOTED_PER_UNDERLYING = 8;

/**
 * Seeds `resting` from the maker's open orders and cancels strays: duplicates
 * on one side of a series, and orders on series we no longer quote.
 */
async function reconcile(quoted: Set<number>) {
  resting.clear();
  const stray: bigint[] = [];
  for (const o of await reader.userOrders(makerSigner.address)) {
    const r = resting.get(o.series_id) ?? {};
    const px = toNumber(BigInt(o.price));
    const buy = o.side === Side.Buy;
    if (!quoted.has(o.series_id) || (buy ? r.bidId : r.askId) !== undefined) {
      stray.push(BigInt(o.id));
      continue;
    }
    if (buy) Object.assign(r, { bidId: BigInt(o.id), bid: px });
    else Object.assign(r, { askId: BigInt(o.id), ask: px });
    resting.set(o.series_id, r);
  }
  for (const id of stray) await maker.cancelOrder(id).catch(() => undefined);
  if (stray.length) log("maker", `cancelled ${stray.length} stray order(s)`);
}

/** The vanilla series of the nearest expiry closest to spot, per underlying. */
function quotedSeries(now: number): Series[] {
  const out: Series[] = [];
  for (const u of deployment.underlyings) {
    const spot = spotOf(u);
    if (!spot) continue;
    const live = getSeries().filter(
      (s) => s.underlying === u && s.expiry > now + 3_600 && (s.kind === OptionKind.Call || s.kind === OptionKind.Put),
    );
    if (!live.length) continue;
    const nearest = Math.min(...live.map((s) => s.expiry));
    out.push(
      ...live
        .filter((s) => s.expiry === nearest)
        .sort((a, b) => Math.abs(toNumber(a.strike) - spot) - Math.abs(toNumber(b.strike) - spot))
        .slice(0, MAX_QUOTED_PER_UNDERLYING),
    );
  }
  return out;
}

const drifted = (old: number | undefined, next: number) => old === undefined || Math.abs(next - old) / Math.max(old, TICK) > 0.15;

/** One pass over the nearest expiry of each underlying. Serialized on the maker account. */
export async function quoteBook() {
  await makerLock.run(async () => {
    const now = Math.floor(Date.now() / 1000);
    const targets = quotedSeries(now);
    await reconcile(new Set(targets.map((s) => s.id)));
    // The book refuses to rest orders worth less than this (USDC).
    const minNotional = toNumber(BigInt(await reader.read(reader.book.min_notional(), "orderbook")));
    for (const s of targets) {
      const spot = spotOf(s.underlying);
      const u = s.underlying;
      const f = fairValue(s, spot).price;
      if (f < TICK * 2) continue; // nothing worth quoting
      const { bid, ask } = makeMarket(f, BOOK_SPREAD_BPS, TICK);
      const units = BOOK_SIZE[u] ?? 1;
      const size = toFixed7(units);
      const r = resting.get(s.id) ?? {};
      try {
        // Requote both sides together: a fresh bid must never cross our own stale ask (or vice versa).
        if (drifted(r.bid, bid) || drifted(r.ask, ask)) {
          if (r.bidId) await maker.cancelOrder(r.bidId).catch(() => undefined); // may have filled
          if (r.askId) await maker.cancelOrder(r.askId).catch(() => undefined);
          Object.assign(r, { bidId: undefined, bid: undefined, askId: undefined, ask: undefined });
          if (bid * units >= minNotional) {
            const res = await maker.placeOrder(s.id, Side.Buy, toFixed7(bid), size, TimeInForce.PostOnly);
            Object.assign(r, { bidId: BigInt(res.order_id), bid });
          }
          if (ask * units >= minNotional) {
            const res = await maker.sellToOpen(s.id, toFixed7(ask), size, TimeInForce.PostOnly);
            Object.assign(r, { askId: BigInt(res.order_id), ask });
          }
        }
        resting.set(s.id, r);
      } catch (e) {
        log("maker", `quote ${s.id} failed: ${(e as Error).message}`);
      }
    }
  });
}

/** Recycles collateral: redeems and settles the maker's expired positions. */
export async function collectExpired() {
  await makerLock.run(async () => {
    const now = Date.now() / 1000;
    for (const p of await reader.positions(makerSigner.address)) {
      const s = getSeries().find((x) => x.id === p.series_id);
      if (!s || s.expiry > now) continue;
      const st = await reader.settlement(s.id).catch(() => null);
      if (!st) continue;
      try {
        if (BigInt(p.long) > 0n) await maker.redeem(s.id);
        if (BigInt(p.short) > 0n) await maker.settleShort(s.id);
      } catch (e) {
        log("maker", `collect ${s.id} failed: ${(e as Error).message}`);
      }
    }
  });
}
