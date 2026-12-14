import { Side, fromUnits } from "@kairos/sdk";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { expiryLabel, nf, px } from "../lib/format";
import { pnlAtExpiry, useAccount, useNow } from "../lib/hooks";
import { relay, type EntryView, type SeriesView } from "../lib/relay";
import { useStore } from "../lib/store";

const TAKER = 0.003;
const SETTLE = 0.001;

/** What closing the position right now would return (USDC; negative = it costs you). */
function sellNow(s: SeriesView, net: number, settled: boolean, mark: number): number | undefined {
  if (settled) return mark * net * (net > 0 ? 1 - SETTLE : 1);
  if (net > 0) return s.bid ? s.bid * net * (1 - TAKER) : undefined;
  if (net < 0) return s.ask ? s.ask * net * (1 + TAKER) : undefined;
  return 0;
}

export default function Portfolio() {
  const { wallet, snapshot, client, act, tick } = useStore();
  const { positions, orders } = useAccount();
  const [entries, setEntries] = useState<Record<number, EntryView>>({});
  useEffect(() => {
    if (!wallet) return setEntries({});
    let live = true;
    const load = () => relay.entries(wallet.address).then((e) => live && setEntries(e)).catch(() => undefined);
    load();
    const t = setInterval(load, 20_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [wallet, tick]);
  const now = useNow(10_000);
  const byId = new Map((snapshot?.series ?? []).map((s) => [s.id, s]));

  if (!wallet) return <div className="page empty">Connect a wallet to see your positions.</div>;

  const rows = positions
    .map((p) => ({ p, s: byId.get(p.series_id) }))
    .filter((r) => r.s && (BigInt(r.p.long) > 0n || BigInt(r.p.short) > 0n))
    .sort((a, b) => a.s!.expiry - b.s!.expiry);

  return (
    <div className="page">
      <div className="page-head">
        <h1>Portfolio</h1>
        <p>
          A filled trade is a position, and positions can't be cancelled. To exit before expiry, <b>sell</b> your options (or{" "}
          <b>buy back</b> ones you wrote, then <b>close</b>). Only resting orders below can be cancelled. After expiry the
          series settles at the oracle price: redeem longs for the payout, and unlock whatever collateral is left on shorts.
        </p>
      </div>
      <div className="stack">
        <div className="panel">
          <div className="panel-h">
            <span>Positions</span>
            <span>USDC · entry excludes fees</span>
          </div>
          {rows.length === 0 ? (
            <div className="empty">No positions yet.</div>
          ) : (
            <table className="grid">
              <thead>
                <tr>
                  <th className="l">Series</th>
                  <th>Long</th>
                  <th>Short</th>
                  <th>Collateral</th>
                  <th title="Average price you paid (or received, for shorts) per option, from your recorded fills. Fees excluded.">Avg entry</th>
                  <th title="Model fair value per option now; after settlement, the actual payout">Mark</th>
                  <th title="Net options × mark">Est. value</th>
                  <th title="What exiting right now returns: the best bid (or cost of buying back at the ask), after the 0.30% fee">Sell now</th>
                  <th title="(Mark − avg entry) × net, plus anything already realized">P&amp;L</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map(({ p, s }) => {
                  const series = s!;
                  const long = Number(p.long) / 1e7;
                  const short = Number(p.short) / 1e7;
                  const expired = series.expiry <= now;
                  const settled = series.settlement !== undefined;
                  const mark = settled ? pnlAtExpiry(series, series.settlement!, 0, true) : series.fair;
                  const net = long - short;
                  const value = net * mark;
                  const exit = sellNow(series, net, settled, mark);
                  const entry = entries[series.id];
                  // Only trust the entry when recorded fills explain the whole on-chain position.
                  const known = !!entry && net !== 0 && Math.abs(entry.net - net) < 1e-6;
                  const pnl = known ? (mark - entry!.avgEntry) * net + entry!.realized : undefined;
                  const closable = !expired && long > 0 && short > 0;
                  return (
                    <tr key={series.id}>
                      <td className="l">{series.name}</td>
                      <td>{long ? nf(long, 4) : "—"}</td>
                      <td>{short ? nf(short, 4) : "—"}</td>
                      <td>{BigInt(p.collateral) > 0n ? fromUnits(BigInt(p.collateral), 4) : "—"}</td>
                      <td title={entry?.approx ? "Multi-leg RFQ: premium split across legs by model value" : undefined}>
                        {known ? `${entry!.approx ? "≈" : ""}${px(entry!.avgEntry)}` : "—"}
                      </td>
                      <td>{px(mark)}</td>
                      <td>{nf(value, 2)}</td>
                      <td className="muted">{exit === undefined ? (net > 0 ? "no bid" : "no offer") : nf(exit, 2)}</td>
                      <td className={pnl === undefined ? "muted" : pnl >= 0 ? "pos" : "neg"} title={known ? undefined : "No recorded entry for this position (e.g. written to yourself, or older than the indexer's history)"}>
                        {pnl === undefined ? "—" : `${pnl >= 0 ? "+" : ""}${nf(pnl, 2)}`}
                      </td>
                      <td className="muted">{settled ? `settled @ ${px(series.settlement!)}` : expired ? "awaiting settlement" : expiryLabel(series.expiry)}</td>
                      <td>
                        {/* A table cell must stay a table cell: flex goes on an inner wrapper. */}
                        <div className="row-actions">
                          {closable && (
                            <button className="ghost" title="Burn matching longs and shorts and unlock collateral" onClick={() => act("Close", () => client.close(series.id, BigInt(p.long) < BigInt(p.short) ? BigInt(p.long) : BigInt(p.short)))}>
                              close {nf(Math.min(long, short), 2)}
                            </button>
                          )}
                          {!expired && long > short && (
                            <Link className="ghost" title="Sell your options on the book or to the market maker" to={`/app/trade?series=${series.id}&side=sell`}>
                              sell
                            </Link>
                          )}
                          {!expired && short > long && (
                            <Link className="ghost" title="Buy back the options you wrote, then close to unlock collateral" to={`/app/trade?series=${series.id}&side=buy`}>
                              buy back
                            </Link>
                          )}
                          {expired && !settled && (
                            <button className="ghost" onClick={() => act("Settle series", () => client.settleSeries(series.id))}>
                              settle
                            </button>
                          )}
                          {settled && long > 0 && (
                            <button className="ghost" onClick={() => act("Redeem", () => client.redeem(series.id))}>
                              redeem
                            </button>
                          )}
                          {settled && short > 0 && (
                            <button className="ghost" onClick={() => act("Settle short", () => client.settleShort(series.id))}>
                              unlock collateral
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="panel">
          <div className="panel-h">
            <span>Open orders</span>
            <span>{orders.length}</span>
          </div>
          {orders.length === 0 ? (
            <div className="empty">No resting orders.</div>
          ) : (
            <table className="grid">
              <thead>
                <tr>
                  <th className="l">Series</th>
                  <th>Side</th>
                  <th>Price</th>
                  <th>Size</th>
                  <th>Escrow</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => {
                  const s = byId.get(o.series_id);
                  return (
                    <tr key={String(o.id)}>
                      <td className="l">{s?.name ?? `#${o.series_id}`}</td>
                      <td className={o.side === Side.Buy ? "pos" : "neg"}>{o.side === Side.Buy ? "buy" : "sell"}</td>
                      <td>{px(Number(o.price) / 1e7)}</td>
                      <td>{fromUnits(BigInt(o.size), 4)}</td>
                      <td>{o.side === Side.Buy ? `${fromUnits(BigInt(o.escrow), 2)} USDC` : `${fromUnits(BigInt(o.size), 4)} longs`}</td>
                      <td>
                        <button className="ghost" onClick={() => act("Cancel order", () => client.cancelOrder(BigInt(o.id)))}>
                          cancel
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
