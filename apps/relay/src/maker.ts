/**
 * Demo market maker.
 *
 * - **RFQ**: prices any 1–4 leg request at fair value ± half a 4% spread,
 *   returns a firm 45-second quote, and later signs the maker's
 *   authorization for exactly that quote.
 * - **Book**: keeps one bid and one ask resting on the vanilla series of the
 *   two nearest expiries closest to the money. Quotes that fair value has
 *   moved too close to are pulled and replaced first, so the book never
 *   offers a trade at about fair or better for the taker.
 *   The underlyings are shared out over several maker accounts (the book caps
 *   open orders per account).
 * - **Vault bids**: the keeper asks it for a bid on each new vault round.
 */
import {
  OptionKind,
  OrderBookClient,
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
import { bookMakers, deployment, log, maker, makerSigner, reader, type BookMaker } from "./env.js";
import { fairValue, getSeries, spotOf } from "./market.js";

const RFQ_SPREAD_BPS = 400;
const BOOK_SPREAD_BPS = 1_000;
const QUOTE_TTL = 45;
const TICK = 0.0001;
/** Resting size per series on the book, in options. */
const BOOK_SIZE: Record<string, number> = { XLM: 1_000, ETH: 2, BTC: 0.1, SOL: 20, XRP: 1_500 };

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

/** Open orders each account may use (the book's cap is 50 per account). */
const ORDER_BUDGET = 48;
/** Upper bound on vanilla series quoted per underlying (closest to the money first). */
const MAX_QUOTED_PER_UNDERLYING = 24;

/** Splits the underlyings over the book makers, in order. */
function assignments(): { m: BookMaker; underlyings: string[] }[] {
  const per = Math.ceil(deployment.underlyings.length / bookMakers.length);
  return bookMakers
    .map((m, i) => ({ m, underlyings: deployment.underlyings.slice(i * per, (i + 1) * per) }))
    .filter((a) => a.underlyings.length > 0);
}

/**
 * Seeds `resting` from one maker's open orders and cancels strays: duplicates
 * on one side of a series, and orders on series it no longer quotes.
 */
async function reconcile(m: BookMaker, quoted: Set<number>) {
  const stray: bigint[] = [];
  const seen = new Map<number, Resting>();
  for (const o of await reader.userOrders(m.address)) {
    const r = seen.get(o.series_id) ?? {};
    const px = toNumber(BigInt(o.price));
    const buy = o.side === Side.Buy;
    if (!quoted.has(o.series_id) || (buy ? r.bidId : r.askId) !== undefined) {
      stray.push(BigInt(o.id));
      continue;
    }
    if (buy) Object.assign(r, { bidId: BigInt(o.id), bid: px });
    else Object.assign(r, { askId: BigInt(o.id), ask: px });
    seen.set(o.series_id, r);
  }
  for (const id of quoted) resting.set(id, seen.get(id) ?? {});
  for (const id of stray) await m.client.cancelOrder(id).catch(() => undefined);
  if (stray.length) log(m.name, `cancelled ${stray.length} stray order(s)`);
}

/** Expiries quoted on the book per underlying, nearest first. */
const QUOTED_EXPIRIES = 2;

/** The vanilla series closest to spot in the nearest expiries, split evenly between them. */
function quotedSeries(now: number, underlyings: string[]): Series[] {
  const perUnderlying = Math.min(MAX_QUOTED_PER_UNDERLYING, Math.floor(ORDER_BUDGET / (2 * underlyings.length)));
  const out: Series[] = [];
  for (const u of underlyings) {
    const spot = spotOf(u);
    if (!spot) continue;
    const live = getSeries().filter(
      (s) => s.underlying === u && s.expiry > now + 3_600 && (s.kind === OptionKind.Call || s.kind === OptionKind.Put),
    );
    const expiries = [...new Set(live.map((s) => s.expiry))].sort((x, y) => x - y).slice(0, QUOTED_EXPIRIES);
    for (const e of expiries) {
      out.push(
        ...live
          .filter((s) => s.expiry === e)
          .sort((a, b) => Math.abs(toNumber(a.strike) - spot) - Math.abs(toNumber(b.strike) - spot))
          .slice(0, Math.floor(perUnderlying / expiries.length)),
      );
    }
  }
  return out;
}

/*
 * Quote width and requote rules.
 *
 * A book pass takes minutes (one transaction per order per account), so a
 * resting quote must survive the spot moving while it waits. The half-spread
 * is the larger of 5% of fair (BOOK_SPREAD_BPS) and what a SPOT_MOVE move in
 * spot does to the option (|delta| × spot × SPOT_MOVE): in-the-money options
 * move almost one-for-one with spot and get wider quotes.
 *
 * A resting quote is *unsafe* once fair value has moved to within 40% of the
 * half-spread of it (or through it): it is close to giving the taker a free
 * trade, so it is replaced first. It is *stale* once it sits more than 160% of
 * the half-spread away: harmless, but no longer a useful market.
 */
const SPOT_MOVE = 0.005;
const SAFE = 0.4;
const FAR = 1.6;
const bidUnsafe = (bid: number, f: number, half: number) => bid > f - Math.max(SAFE * half, TICK);
const askUnsafe = (ask: number, f: number, half: number) => ask < f + Math.max(SAFE * half, TICK);
const bidStale = (bid: number, f: number, half: number) => bid < f - FAR * half - TICK;
const askStale = (ask: number, f: number, half: number) => ask > f + FAR * half + TICK;

/** Fair value and the half-spread to quote around it. */
function pricing(s: Series) {
  const spot = spotOf(s.underlying);
  const g = fairValue(s, spot);
  const half = Math.max((g.price * BOOK_SPREAD_BPS) / 20_000, Math.abs(g.delta) * spot * SPOT_MOVE, TICK);
  return { f: g.price, half };
}

/** One pass over the quoted expiries of each underlying; makers run in parallel, each serialized on its own account. */
export async function quoteBook() {
  // The book refuses to rest orders worth less than this (USDC).
  const minNotional = toNumber(BigInt(await reader.read(reader.book.min_notional(), "orderbook")));
  await Promise.all(assignments().map(({ m, underlyings }) => m.lock.run(() => quoteFor(m, underlyings, minNotional))));
}

async function quoteFor(m: BookMaker, underlyings: string[], minNotional: number) {
  const now = Math.floor(Date.now() / 1000);
  const targets = quotedSeries(now, underlyings);
  await reconcile(m, new Set(targets.map((s) => s.id)));
  const unsafe = (s: Series) => {
    const r = resting.get(s.id) ?? {};
    const { f, half } = pricing(s);
    return (r.bid !== undefined && bidUnsafe(r.bid, f, half)) || (r.ask !== undefined && askUnsafe(r.ask, f, half));
  };
  // Quotes someone could pick off go first; the rest of the pass can take minutes.
  targets.sort((a, b) => Number(unsafe(b)) - Number(unsafe(a)));
  let replaced = 0;
  for (const s of targets) {
    const { f, half } = pricing(s); // fresh: spots refresh while the pass runs
    const r = resting.get(s.id) ?? {};
    const units = BOOK_SIZE[s.underlying] ?? 1;
    const size = toFixed7(units);
    const { bid, ask } = makeMarket(f, (2 * half * 10_000) / Math.max(f, TICK), TICK);
    // Below the book's minimum (or worthless): quote nothing, and pull what rests.
    const wantBid = f >= TICK * 2 && bid * units >= minNotional;
    const wantAsk = f >= TICK * 2 && ask * units >= minNotional;
    const redoBid = r.bid === undefined ? wantBid : !wantBid || bidUnsafe(r.bid, f, half) || bidStale(r.bid, f, half);
    const redoAsk = r.ask === undefined ? wantAsk : !wantAsk || askUnsafe(r.ask, f, half) || askStale(r.ask, f, half);
    try {
      // Pull first, then place: a kept quote sits on its own side of fair, so a
      // new quote on the other side can never cross it.
      // A failed cancel (the order filled, or a transient error) skips that
      // side until the next pass re-reads the book, so we never double up.
      let bidFree = true;
      let askFree = true;
      if (redoBid && r.bidId) {
        bidFree = await m.client.cancelOrder(r.bidId).then(() => true, () => false);
        if (bidFree) Object.assign(r, { bidId: undefined, bid: undefined });
      }
      if (redoAsk && r.askId) {
        askFree = await m.client.cancelOrder(r.askId).then(() => true, () => false);
        if (askFree) Object.assign(r, { askId: undefined, ask: undefined });
      }
      if (redoBid && bidFree && wantBid && (r.ask === undefined || bid < r.ask)) {
        const res = await m.client.placeOrder(s.id, Side.Buy, toFixed7(bid), size, TimeInForce.PostOnly);
        Object.assign(r, { bidId: BigInt(res.order_id), bid });
      }
      if (redoAsk && askFree && wantAsk && (r.bid === undefined || ask > r.bid)) {
        const res = await m.client.sellToOpen(s.id, toFixed7(ask), size, TimeInForce.PostOnly);
        Object.assign(r, { askId: BigInt(res.order_id), ask });
      }
      if (redoBid || redoAsk) replaced++;
    } catch (e) {
      log(m.name, `quote ${s.id} failed: ${(e as Error).message}`);
    }
    resting.set(s.id, r);
  }
  if (replaced) log(m.name, `requoted ${replaced} of ${targets.length} series`);
}

/**
 * Cancels the makers' orders on order books this deployment has retired, so
 * their escrow (USDC and longs) comes back after a redeploy. Runs at start-up.
 */
export async function drainRetiredBooks() {
  for (const old of deployment.retired?.orderbook ?? []) {
    await Promise.all(
      bookMakers.map((m) =>
        m.lock.run(async () => {
          const book = new OrderBookClient(m.client.opts(old));
          const orders = await m.client.read(book.user_orders({ owner: m.address }), "orderbook").catch(() => []);
          let n = 0;
          for (const o of orders) {
            await m.client
              .send(book.cancel_order({ owner: m.address, order_id: BigInt(o.id) }), "orderbook")
              .then(() => n++, (e) => log(m.name, `retired cancel ${o.id} failed: ${(e as Error).message}`));
          }
          if (n) log(m.name, `cancelled ${n} order(s) on retired book ${old.slice(0, 6)}…`);
        }),
      ),
    );
  }
}

/** Recycles collateral: redeems and settles every maker's expired positions. */
export async function collectExpired() {
  await Promise.all(
    bookMakers.map((m) =>
      m.lock.run(async () => {
        const now = Date.now() / 1000;
        for (const p of await reader.positions(m.address)) {
          const s = getSeries().find((x) => x.id === p.series_id);
          if (!s || s.expiry > now) continue;
          const st = await reader.settlement(s.id).catch(() => null);
          if (!st) continue;
          try {
            if (BigInt(p.long) > 0n) await m.client.redeem(s.id);
            if (BigInt(p.short) > 0n) await m.client.settleShort(s.id);
          } catch (e) {
            log(m.name, `collect ${s.id} failed: ${(e as Error).message}`);
          }
        }
      }),
    ),
  );
}
