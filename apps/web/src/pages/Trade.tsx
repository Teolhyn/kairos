import { Side, TimeInForce, fromUnits, prepareFill, submitFill, toUnits, type Level, type QuoteResponse } from "@kairos/sdk";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { PayoffChart } from "../components/PayoffChart";
import { deployment } from "../lib/deployment";
import { countdown, expiryLabel, nf, pct, px, strike as fmtStrike } from "../lib/format";
import { isVanilla, maxPayout, pnlAtExpiry, useAccount, useNow } from "../lib/hooks";
import { relay, type SeriesView } from "../lib/relay";
import { useStore } from "../lib/store";

const TICK = 0.0001;
const TAKER_BPS = 30;

type Venue = "book" | "rfq";

export default function Trade() {
  const { snapshot } = useStore();
  const now = useNow(5000);
  const [underlying, setUnderlying] = useState(deployment.underlyings[0]);
  const [expiry, setExpiry] = useState<number>();
  const [selected, setSelected] = useState<{ id: number; side: "buy" | "sell" }>();

  const live = useMemo(
    () => (snapshot?.series ?? []).filter((s) => s.underlying === underlying && s.expiry > now),
    [snapshot, underlying, now],
  );
  const expiries = useMemo(() => [...new Set(live.map((s) => s.expiry))].sort((a, b) => a - b), [live]);
  const exp = expiry && expiries.includes(expiry) ? expiry : expiries[0];
  const atExpiry = live.filter((s) => s.expiry === exp);
  const spot = snapshot?.spots[underlying] ?? 0;
  const series = snapshot?.series.find((s) => s.id === selected?.id);

  // Deep link from Portfolio: /app/trade?series=12&side=sell
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const id = Number(params.get("series"));
    const target = snapshot?.series.find((s) => s.id === id);
    if (!target) return;
    setUnderlying(target.underlying);
    setExpiry(target.expiry);
    setSelected({ id: target.id, side: params.get("side") === "sell" ? "sell" : "buy" });
    setParams({}, { replace: true });
  }, [snapshot, params, setParams]);

  // Default selection: the nearest-the-money call.
  useEffect(() => {
    if (series && series.underlying === underlying && series.expiry === exp) return;
    const calls = atExpiry.filter((s) => s.kind === 0);
    if (!calls.length) return;
    const atm = calls.reduce((a, b) => (Math.abs(b.strike - spot) < Math.abs(a.strike - spot) ? b : a));
    setSelected({ id: atm.id, side: "buy" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [underlying, exp, atExpiry.length]);

  return (
    <div className="trade">
      <div className="stack">
        <div className="trade-bar">
          <div className="tabs">
            {deployment.underlyings.map((u) => (
              <button key={u} className={u === underlying ? "on" : ""} onClick={() => setUnderlying(u)}>
                {u}
              </button>
            ))}
          </div>
          <span className="spot">{px(spot)}</span>
          <span className="muted mono">USDC · oracle spot</span>
          <div className="tabs" style={{ marginLeft: "auto" }}>
            {expiries.map((e) => (
              <button key={e} className={e === exp ? "on" : ""} onClick={() => setExpiry(e)}>
                {expiryLabel(e)} <span className="muted">· {countdown(e, now)}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="panel">
          <div className="panel-h">
            <span>Option chain · {underlying} · {exp ? expiryLabel(exp) : "—"}</span>
            <span>Click a bid to sell, an ask to buy</span>
          </div>
          {atExpiry.length === 0 ? (
            <div className="empty">{snapshot ? "No live series for this expiry yet. The keeper lists ladders every minute." : "Loading market…"}</div>
          ) : (
            <Chain series={atExpiry} spot={spot} selected={selected} onPick={setSelected} />
          )}
        </div>

        <div className="cols-2">
          <Spreads series={atExpiry.filter((s) => !isVanilla(s))} selected={selected} onPick={setSelected} />
          {series ? <Depth series={series} /> : <div className="panel" />}
        </div>
      </div>

      <div className="stack">
        {series ? (
          <Ticket key={series.id} series={series} spot={snapshot?.spots[series.underlying] ?? 0} side={selected!.side} onSide={(side) => setSelected({ id: series.id, side })} />
        ) : (
          <div className="panel empty">Pick a series from the chain.</div>
        )}
      </div>
    </div>
  );
}

function Chain({
  series,
  spot,
  selected,
  onPick,
}: {
  series: SeriesView[];
  spot: number;
  selected?: { id: number; side: string };
  onPick: (s: { id: number; side: "buy" | "sell" }) => void;
}) {
  const strikes = [...new Set(series.filter(isVanilla).map((s) => s.strike))].sort((a, b) => a - b);
  const atm = strikes.reduce((a, b) => (Math.abs(b - spot) < Math.abs(a - spot) ? b : a), strikes[0]);
  const cell = (s: SeriesView | undefined, side: "buy" | "sell", cls: string) => {
    if (!s) return <td className={cls}>—</td>;
    const v = side === "buy" ? s.ask : s.bid;
    const on = selected?.id === s.id && selected.side === side;
    return (
      <td className={`q ${cls} ${side === "buy" ? "ask" : "bid"} ${on ? "sel" : ""}`} onClick={() => onPick({ id: s.id, side })} title={side === "buy" ? "Buy" : "Sell"}>
        {v ? px(v) : "—"}
      </td>
    );
  };
  return (
    <table className="grid chain">
      <thead>
        <tr>
          <th colSpan={5} className="side-h">
            Calls
          </th>
          <th />
          <th colSpan={5} className="side-h">
            Puts
          </th>
        </tr>
        <tr>
          <th>IV</th>
          <th>Δ</th>
          <th>OI</th>
          <th>Bid</th>
          <th>Ask</th>
          <th className="k">Strike</th>
          <th>Bid</th>
          <th>Ask</th>
          <th>OI</th>
          <th>Δ</th>
          <th>IV</th>
        </tr>
      </thead>
      <tbody>
        {strikes.map((k) => {
          const c = series.find((s) => s.kind === 0 && s.strike === k);
          const p = series.find((s) => s.kind === 1 && s.strike === k);
          return (
            <tr key={k} className={`${k < spot ? "itm-call" : "itm-put"} ${k === atm ? "atm" : ""}`}>
              <td className="c muted">{c ? pct(c.iv, 0) : ""}</td>
              <td className="c">{c ? c.delta.toFixed(2) : ""}</td>
              <td className="c muted">{c ? nf(c.openInterest, 0) : ""}</td>
              {cell(c, "sell", "c")}
              {cell(c, "buy", "c")}
              <td className="k">{fmtStrike(k)}</td>
              {cell(p, "sell", "p")}
              {cell(p, "buy", "p")}
              <td className="p muted">{p ? nf(p.openInterest, 0) : ""}</td>
              <td className="p">{p ? p.delta.toFixed(2) : ""}</td>
              <td className="p muted">{p ? pct(p.iv, 0) : ""}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Spreads({
  series,
  selected,
  onPick,
}: {
  series: SeriesView[];
  selected?: { id: number };
  onPick: (s: { id: number; side: "buy" | "sell" }) => void;
}) {
  return (
    <div className="panel">
      <div className="panel-h">
        <span>Spreads · defined risk · RFQ</span>
      </div>
      {series.length === 0 ? (
        <div className="empty">No spreads listed for this expiry.</div>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <th className="l">Series</th>
              <th>Fair</th>
              <th>Max gain</th>
              <th>Δ</th>
            </tr>
          </thead>
          <tbody>
            {series.map((s) => (
              <tr key={s.id} onClick={() => onPick({ id: s.id, side: "buy" })} style={{ cursor: "pointer" }} className={selected?.id === s.id ? "on" : ""}>
                <td className="l">
                  {selected?.id === s.id ? <span style={{ color: "var(--signal)" }}>▸ </span> : null}
                  {s.kind === 2 ? "Bull call" : "Bear put"} {fmtStrike(s.strike)}/{fmtStrike(s.strike2)}
                </td>
                <td>{px(s.fair)}</td>
                <td>{px(s.strike2 - s.strike - s.fair)}</td>
                <td>{s.delta.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Depth({ series }: { series: SeriesView }) {
  const { client, tick } = useStore();
  const [book, setBook] = useState<{ bids: Level[]; asks: Level[] }>({ bids: [], asks: [] });
  useEffect(() => {
    let live = true;
    const load = () =>
      Promise.all([client.depth(series.id, Side.Buy, 6), client.depth(series.id, Side.Sell, 6)])
        .then(([bids, asks]) => live && setBook({ bids, asks }))
        .catch(() => undefined);
    load();
    const t = setInterval(load, 15_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [client, series.id, tick]);
  const max = Math.max(1, ...[...book.bids, ...book.asks].map((l) => Number(l.size)));
  const row = (l: Level, color: string) => (
    <tr key={String(l.price)}>
      <td className="l depth-bar" style={{ color }}>
        <i style={{ width: `${(Number(l.size) / max) * 100}%`, background: color }} />
        {px(Number(l.price) / 1e7)}
      </td>
      <td>{fromUnits(BigInt(l.size), 2)}</td>
      <td className="muted">{l.orders}</td>
    </tr>
  );
  return (
    <div className="panel depth">
      <div className="panel-h">
        <span>Order book · {series.name}</span>
        <span>USDC</span>
      </div>
      {!isVanilla(series) ? (
        <div className="empty">Spreads trade over RFQ.</div>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <th className="l">Price</th>
              <th>Size</th>
              <th>Orders</th>
            </tr>
          </thead>
          <tbody>
            {[...book.asks].reverse().map((l) => row(l, "var(--d-down)"))}
            <tr>
              <td colSpan={3} className="l muted" style={{ fontSize: 11 }}>
                fair {px(series.fair)} · IV {pct(series.iv, 0)}
              </td>
            </tr>
            {book.bids.map((l) => row(l, "var(--d-up)"))}
            {book.bids.length + book.asks.length === 0 && (
              <tr>
                <td colSpan={3} className="muted l">
                  Empty book.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Ticket({ series, spot, side, onSide }: { series: SeriesView; spot: number; side: "buy" | "sell"; onSide: (s: "buy" | "sell") => void }) {
  const { wallet, client, act } = useStore();
  const { positions } = useAccount();
  const vanilla = isVanilla(series);
  const [venue, setVenue] = useState<Venue>(vanilla ? "book" : "rfq");
  const [size, setSize] = useState("1");
  const [price, setPrice] = useState(() => (side === "buy" ? series.ask || series.fair : series.bid || series.fair).toFixed(4));
  const [quote, setQuote] = useState<QuoteResponse>();
  const now = useNow(500);

  useEffect(() => {
    setPrice((side === "buy" ? series.ask || series.fair : series.bid || series.fair).toFixed(4));
    setQuote(undefined);
  }, [side, series.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const held = Number(positions.find((p) => p.series_id === series.id)?.long ?? 0n) / 1e7;
  // Selling something you hold: default to closing out exactly what you have.
  useEffect(() => {
    if (side === "sell" && held > 0) setSize(String(held));
  }, [side, held, series.id]);
  const qty = Number(size) || 0;
  const px0 = venue === "rfq" && quote ? Math.abs(Number(quote.quote.premium) / 1e7) / qty : Number(price) || 0;
  const premium = px0 * qty;
  const fee = (premium * TAKER_BPS) / 10_000;
  const long = side === "buy";
  const writes = !long && held < qty;
  const collateral = writes
    ? series.kind === 0
      ? `${nf(qty, 4)} ${series.underlying}`
      : `${nf(qty * maxPayout(series), 2)} USDC`
    : "—";
  const breakeven =
    series.kind === 0 || series.kind === 2 ? series.strike + px0 : series.kind === 1 ? series.strike - px0 : series.strike2 - px0;

  const span = Math.max(series.strike * 0.35, Math.abs(spot - series.strike) * 1.6, (series.strike2 - series.strike) * 2.5);
  const lo = Math.max(0, (series.strike2 ? (series.strike + series.strike2) / 2 : series.strike) - span);
  const hi = (series.strike2 ? (series.strike + series.strike2) / 2 : series.strike) + span;

  async function submitBook() {
    const p = Math.round(Number(price) / TICK) * TICK;
    const priceU = toUnits(p.toFixed(4));
    const sizeU = toUnits(size);
    if (long) {
      await act("Buy order", () => client.placeOrder(series.id, Side.Buy, priceU, sizeU, TimeInForce.Gtc), () => "Order placed");
    } else if (!writes) {
      await act("Sell order", () => client.placeOrder(series.id, Side.Sell, priceU, sizeU, TimeInForce.Gtc), () => "Order placed");
    } else {
      await act("Sell to open", () => client.sellToOpen(series.id, priceU, sizeU, TimeInForce.Gtc), () => "Options written and listed");
    }
  }

  async function requestQuote() {
    if (!wallet) return;
    const q = await act(
      "Request quote",
      () => relay.quote({ taker: wallet.address, legs: [{ seriesId: series.id, amount: toUnits(size).toString(), side }] }),
      (r) => `Quote: ${fromUnits(BigInt(r.quote.premium), 4)} USDC, firm for 45s`,
    );
    if (q) setQuote(q);
  }

  async function fill() {
    if (!quote) return;
    await act(
      "RFQ fill",
      async () => {
        const json = await prepareFill(client, quote.quote);
        const { tx } = await relay.sign(quote.quote.id, json);
        return submitFill(client, json, tx, quote.quote);
      },
      () => "Filled. The position is in your portfolio.",
    );
    setQuote(undefined);
  }

  const quoteLeft = quote ? quote.quote.valid_until - now : 0;
  const disabled = !wallet || qty <= 0;

  return (
    <>
      <div className="panel">
        <div className="panel-h">
          <span>{series.name}</span>
          <span>{countdown(series.expiry, now)} left</span>
        </div>
        <div className="panel-b">
          <div className="tabs full" style={{ marginBottom: 12 }}>
            <button className={`buy ${long ? "on" : ""}`} onClick={() => onSide("buy")}>
              Buy
            </button>
            <button className={`sell ${!long ? "on" : ""}`} onClick={() => onSide("sell")}>
              Sell
            </button>
          </div>
          <div className="tabs full" style={{ marginBottom: 14 }}>
            <button className={venue === "book" ? "on" : ""} onClick={() => vanilla && setVenue("book")} disabled={!vanilla} title={vanilla ? "" : "Spreads trade over RFQ"}>
              Order book
            </button>
            <button className={venue === "rfq" ? "on" : ""} onClick={() => setVenue("rfq")}>
              RFQ
            </button>
          </div>
          <div className="field">
            <label>
              <span>Size</span>
              <span>{series.underlying} options</span>
            </label>
            <input inputMode="decimal" value={size} onChange={(e) => (setSize(e.target.value), setQuote(undefined))} />
          </div>
          {venue === "book" && (
            <div className="field">
              <label>
                <span>Limit price</span>
                <span>
                  bid {px(series.bid)} · ask {px(series.ask)}
                </span>
              </label>
              <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
            </div>
          )}

          <div className="kv">
            <span>Premium</span>
            <span>{premium ? `${nf(premium, 4)} USDC` : "—"}</span>
          </div>
          <div className="kv">
            <span>Taker fee · 0.30%</span>
            <span>{premium ? nf(fee, 4) : "—"}</span>
          </div>
          {!long && (
            <div className="kv">
              <span>{writes ? "Collateral to lock" : "From your longs"}</span>
              <span>{writes ? collateral : `${nf(qty, 4)} held`}</span>
            </div>
          )}
          <div className="kv">
            <span>Break-even</span>
            <span>{px0 ? px(breakeven) : "—"}</span>
          </div>
          <div className="kv total">
            <span>{long ? "Max loss" : "Max gain"}</span>
            <span>{premium ? `${nf(premium + (long ? fee : -fee), 4)} USDC` : "—"}</span>
          </div>

          <div style={{ marginTop: 14 }}>
            {!wallet ? (
              <button className="go off" disabled>
                Connect a wallet to trade
              </button>
            ) : venue === "book" ? (
              <button className="go" disabled={disabled} onClick={submitBook}>
                {long ? "Place buy order" : writes ? "Write & sell" : "Place sell order"}
              </button>
            ) : quote && quoteLeft > 0 ? (
              <button className="go" onClick={fill}>
                Accept {fromUnits(BigInt(quote.quote.premium) < 0n ? -BigInt(quote.quote.premium) : BigInt(quote.quote.premium), 4)} USDC · {Math.ceil(quoteLeft)}s
              </button>
            ) : (
              <button className="go" disabled={disabled} onClick={requestQuote}>
                Request quote
              </button>
            )}
          </div>
          <p className="hint" style={{ marginTop: 10 }}>
            {venue === "book"
              ? long
                ? "Escrows USDC at your limit. Any part that matches an existing offer fills immediately and becomes a position; the rest rests on the book as an order you can cancel from Portfolio."
                : writes
                  ? "You don't hold this option, so selling writes it first: collateral is locked until expiry or until you buy back and close."
                  : "Escrows your longs at your limit. Any part that matches fills immediately; the rest rests as an order you can cancel from Portfolio."
              : "The market maker signs a firm quote for exactly this trade, and you co-sign and submit. It settles atomically, or not at all."}
          </p>
        </div>
      </div>

      <div className="panel">
        <div className="panel-h">
          <span>P&amp;L at expiry · {long ? "long" : "short"} {nf(qty, 2)}</span>
          <span>USDC</span>
        </div>
        <div className="panel-b">
          <PayoffChart
            theme="dark"
            pnl={(s) => pnlAtExpiry(series, s, px0 || series.fair, long) * qty}
            lo={lo}
            hi={hi}
            spot={spot}
            marks={series.strike2 ? [{ at: series.strike, label: "K1" }, { at: series.strike2, label: "K2" }] : [{ at: series.strike, label: "K" }]}
            height={220}
            format={(n) => px(n)}
          />
          <div className="kv">
            <span>Δ · Γ · Vega · Θ/day</span>
            <span>
              {series.delta.toFixed(2)} · {series.gamma.toPrecision(2)} · {series.vega.toPrecision(2)} · {series.theta.toPrecision(2)}
            </span>
          </div>
        </div>
      </div>
    </>
  );
}
