/**
 * Keeps one bid and one ask resting on the order book for the vanilla series
 * closest to the money, for one account. Used by the relay's own makers and
 * by the standalone bot (`pnpm maker`); it needs no keeper or admin keys.
 *
 * Each pass re-reads the account's open orders, so fills and manual cancels
 * are picked up, then:
 * - pulls quotes that fair value has moved too close to (or through) first,
 *   so the book never offers a trade at about fair or better for the taker;
 * - refreshes quotes that have drifted too far from fair to be useful;
 * - pulls quotes on options that became too cheap to rest.
 */
import { OptionKind, Side, TimeInForce, makeMarket, toNumber, type KairosClient, type Series } from "@kairos/sdk";
import { MAX_FEE_XLM, canLockXlm, ensureGas, xlmBalance } from "./gas.js";

/** The book's cap is 50 open orders per account; keep a little headroom. */
export const ORDER_BUDGET = 48;
const TICK = 0.0001;
const toFixed7 = (x: number) => BigInt(Math.round(x * 1e7));

export interface QuoterConfig {
  /** Underlyings this account quotes. */
  underlyings: string[];
  /** How many of the nearest expiries to quote. */
  expiries: number;
  /** Vanilla series quoted per underlying, closest to the money first, split evenly over the expiries. */
  seriesPerUnderlying: number;
  /** Full bid-ask spread around fair value, in basis points of fair. */
  spreadBps: number;
  /**
   * Each side is also at least what this fractional spot move does to the
   * option (|delta| × spot × spotMove), so in-the-money quotes survive the
   * minutes a pass can take.
   */
  spotMove: number;
  /** Requote when fair comes within this fraction of the half-spread of a quote. */
  safe: number;
  /** Requote when a quote sits more than this many half-spreads from fair. */
  far: number;
  /** Resting size per quote, in options, by underlying. */
  size: Record<string, number>;
  /** Skip expiries closer than this many seconds. */
  minLead: number;
}

export const DEFAULT_QUOTER: Omit<QuoterConfig, "underlyings" | "size"> = {
  expiries: 2,
  seriesPerUnderlying: 24,
  spreadBps: 1_000,
  spotMove: 0.005,
  safe: 0.4,
  far: 1.6,
  minLead: 3_600,
};

/** Where the quoter reads series, spots and fair values from. */
export interface MarketData {
  series(): Series[];
  spot(underlying: string): number | undefined;
  fair(s: Series, spot: number): { price: number; delta: number };
}

interface Resting {
  bidId?: bigint;
  askId?: bigint;
  bid?: number;
  ask?: number;
}

export class BookQuoter {
  private resting = new Map<number, Resting>();

  constructor(
    readonly name: string,
    readonly client: KairosClient,
    readonly address: string,
    readonly cfg: QuoterConfig,
    private readonly market: MarketData,
    private readonly log: (msg: string) => void,
  ) {
    client.maxFee = MAX_FEE_XLM;
  }

  /** Series quoted per underlying after the per-account order cap. */
  get perUnderlying(): number {
    const n = Math.max(this.cfg.underlyings.length, 1);
    return Math.min(this.cfg.seriesPerUnderlying, Math.floor(ORDER_BUDGET / (2 * n)));
  }

  /** The vanilla series closest to spot in the nearest expiries. */
  targets(now = Math.floor(Date.now() / 1000)): Series[] {
    const out: Series[] = [];
    for (const u of this.cfg.underlyings) {
      const spot = this.market.spot(u);
      if (!spot) continue;
      const live = this.market
        .series()
        .filter((s) => s.underlying === u && s.expiry > now + this.cfg.minLead && (s.kind === OptionKind.Call || s.kind === OptionKind.Put));
      const expiries = [...new Set(live.map((s) => s.expiry))].sort((a, b) => a - b).slice(0, this.cfg.expiries);
      for (const e of expiries) {
        out.push(
          ...live
            .filter((s) => s.expiry === e)
            .sort((a, b) => Math.abs(toNumber(a.strike) - spot) - Math.abs(toNumber(b.strike) - spot))
            .slice(0, Math.floor(this.perUnderlying / expiries.length)),
        );
      }
    }
    return out;
  }

  /** Fair value and the half-spread to quote around it. */
  private pricing(s: Series) {
    const spot = this.market.spot(s.underlying) ?? 0;
    const g = this.market.fair(s, spot);
    const half = Math.max((g.price * this.cfg.spreadBps) / 20_000, Math.abs(g.delta) * spot * this.cfg.spotMove, TICK);
    return { f: g.price, half };
  }

  private bidUnsafe = (bid: number, f: number, half: number) => bid > f - Math.max(this.cfg.safe * half, TICK);
  private askUnsafe = (ask: number, f: number, half: number) => ask < f + Math.max(this.cfg.safe * half, TICK);
  private bidStale = (bid: number, f: number, half: number) => bid < f - this.cfg.far * half - TICK;
  private askStale = (ask: number, f: number, half: number) => ask > f + this.cfg.far * half + TICK;

  /**
   * Seeds `resting` from the account's open orders and cancels strays:
   * duplicates on one side of a series, and orders on series no longer quoted.
   */
  private async reconcile(quoted: Set<number>) {
    const stray: bigint[] = [];
    const seen = new Map<number, Resting>();
    for (const o of await this.client.userOrders(this.address)) {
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
    this.resting.clear();
    for (const id of quoted) this.resting.set(id, seen.get(id) ?? {});
    for (const id of stray) await this.client.cancelOrder(id).catch(() => undefined);
    if (stray.length) this.log(`cancelled ${stray.length} stray order(s)`);
  }

  /** One quoting pass. `minNotional` is the book's smallest restable order, in USDC. */
  async pass(minNotional: number) {
    const targets = this.targets();
    await this.reconcile(new Set(targets.map((s) => s.id)));
    const unsafe = (s: Series) => {
      const r = this.resting.get(s.id) ?? {};
      const { f, half } = this.pricing(s);
      return (r.bid !== undefined && this.bidUnsafe(r.bid, f, half)) || (r.ask !== undefined && this.askUnsafe(r.ask, f, half));
    };
    // Quotes someone could pick off go first; the rest of the pass can take minutes.
    targets.sort((a, b) => Number(unsafe(b)) - Number(unsafe(a)));
    let replaced = 0;
    for (const s of targets) {
      const { f, half } = this.pricing(s); // fresh: spots refresh while the pass runs
      const r = this.resting.get(s.id) ?? {};
      const units = this.cfg.size[s.underlying] ?? 1;
      const size = toFixed7(units);
      const { bid, ask } = makeMarket(f, (2 * half * 10_000) / Math.max(f, TICK), TICK);
      // Below the book's minimum (or worthless): quote nothing, and pull what rests.
      const wantBid = f >= TICK * 2 && bid * units >= minNotional;
      const wantAsk = f >= TICK * 2 && ask * units >= minNotional;
      const redoBid = r.bid === undefined ? wantBid : !wantBid || this.bidUnsafe(r.bid, f, half) || this.bidStale(r.bid, f, half);
      const redoAsk = r.ask === undefined ? wantAsk : !wantAsk || this.askUnsafe(r.ask, f, half) || this.askStale(r.ask, f, half);
      try {
        // Pull first, then place: a kept quote sits on its own side of fair, so a
        // new quote on the other side can never cross it. A failed cancel (the
        // order filled, or a transient error) skips that side until the next
        // pass re-reads the book, so we never double up.
        let bidFree = true;
        let askFree = true;
        if (redoBid && r.bidId) {
          bidFree = await this.client.cancelOrder(r.bidId).then(() => true, () => false);
          if (bidFree) Object.assign(r, { bidId: undefined, bid: undefined });
        }
        if (redoAsk && r.askId) {
          askFree = await this.client.cancelOrder(r.askId).then(() => true, () => false);
          if (askFree) Object.assign(r, { askId: undefined, ask: undefined });
        }
        if (redoBid && bidFree && wantBid && (r.ask === undefined || bid < r.ask)) {
          const res = await this.client.placeOrder(s.id, Side.Buy, toFixed7(bid), size, TimeInForce.PostOnly);
          Object.assign(r, { bidId: BigInt(res.order_id), bid });
        }
        // An XLM call locks XLM: leave enough of it for fees.
        const locksXlm = s.underlying === "XLM" && s.kind === OptionKind.Call;
        const affordable = async () => !locksXlm || canLockXlm(await xlmBalance(this.client, this.address), units);
        if (redoAsk && askFree && wantAsk && (r.bid === undefined || ask > r.bid) && (await affordable())) {
          const res = await this.client.sellToOpen(s.id, toFixed7(ask), size, TimeInForce.PostOnly);
          Object.assign(r, { askId: BigInt(res.order_id), ask });
        }
        if (redoBid || redoAsk) replaced++;
      } catch (e) {
        this.log(`quote ${s.id} failed: ${(e as Error).message}`);
      }
      this.resting.set(s.id, r);
    }
    if (replaced) this.log(`requoted ${replaced} of ${targets.length} series`);
  }

  /**
   * One full turn: fees first, then the collateral of expired options, then
   * quotes. In this order a drained account can always recover. A step that
   * fails does not hold up the next.
   */
  async turn(minNotional: number) {
    await ensureGas(this.client, this.address, this.log).catch((e) => this.log(`XLM top-up failed: ${(e as Error).message}`));
    await this.collect().catch((e) => this.log(`collect failed: ${(e as Error).message}`));
    await this.pass(minNotional).catch((e) => this.log(`pass failed: ${(e as Error).message}`));
  }

  /** Recycles collateral: redeems and settles this account's expired, settled positions. */
  async collect() {
    const now = Date.now() / 1000;
    for (const p of await this.client.positions(this.address)) {
      const s = this.market.series().find((x) => x.id === p.series_id);
      if (!s || s.expiry > now) continue;
      const st = await this.client.settlement(s.id).catch(() => null);
      if (!st) continue;
      try {
        if (BigInt(p.long) > 0n) await this.client.redeem(s.id);
        if (BigInt(p.short) > 0n) await this.client.settleShort(s.id);
      } catch (e) {
        this.log(`collect ${s.id} failed: ${(e as Error).message}`);
      }
    }
  }

  /** Cancels every open order of this account (on shutdown, or before handing over). */
  async cancelAll() {
    let n = 0;
    for (const o of await this.client.userOrders(this.address)) {
      await this.client.cancelOrder(BigInt(o.id)).then(() => n++, () => undefined);
    }
    this.resting.clear();
    return n;
  }
}
