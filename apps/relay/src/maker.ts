/**
 * Demo market maker.
 *
 * - **RFQ**: prices any 1–4 leg request at fair value ± half a 4% spread,
 *   returns a firm 45-second quote, and later signs the maker's
 *   authorization for exactly that quote.
 * - **Book**: one `BookQuoter` (see book-quoter.ts) per maker account keeps
 *   bids and asks resting on the series closest to the money. The
 *   underlyings are shared out over the accounts (the book caps open orders
 *   per account).
 * - **Vault bids**: the keeper asks it for a bid on each new vault round.
 */
import {
  OrderBookClient,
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
import { BookQuoter, DEFAULT_QUOTER } from "./book-quoter.js";
import { bookMakers, deployment, log, maker, makerSigner, reader, type BookMaker } from "./env.js";
import { fairValue } from "./fair.js";
import { getSeries, spotOf } from "./market.js";

const RFQ_SPREAD_BPS = 400;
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

const market = { series: getSeries, spot: spotOf, fair: fairValue };

/** One quoter per book-maker account; the underlyings are shared out over them, in order. */
const desks: { m: BookMaker; q: BookQuoter }[] = bookMakers.map((m, i) => {
  const per = Math.ceil(deployment.underlyings.length / bookMakers.length);
  const underlyings = deployment.underlyings.slice(i * per, (i + 1) * per);
  const cfg = { ...DEFAULT_QUOTER, underlyings, size: BOOK_SIZE };
  return { m, q: new BookQuoter(m.name, m.client, m.address, cfg, market, (msg) => log(m.name, msg)) };
});

/** One pass for every maker account, in parallel; each is serialized on its own account. */
export async function quoteBook() {
  // The book refuses to rest orders worth less than this (USDC).
  const minNotional = toNumber(BigInt(await reader.read(reader.book.min_notional(), "orderbook")));
  await Promise.all(desks.filter((d) => d.q.cfg.underlyings.length).map(({ m, q }) => m.lock.run(() => q.pass(minNotional))));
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
  await Promise.all(desks.map(({ m, q }) => m.lock.run(() => q.collect())));
}
