import { Side, fromUnits } from "@kairos/sdk";
import { Link } from "react-router-dom";
import { expiryLabel, nf, px } from "../lib/format";
import { pnlAtExpiry, useAccount, useNow } from "../lib/hooks";
import { useStore } from "../lib/store";

export default function Portfolio() {
  const { wallet, snapshot, client, act } = useStore();
  const { positions, orders } = useAccount();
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
            <span>{rows.length}</span>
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
                  <th>Mark</th>
                  <th>Value at mark</th>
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
                  const value = (long - short) * mark;
                  const closable = !expired && long > 0 && short > 0;
                  return (
                    <tr key={series.id}>
                      <td className="l">{series.name}</td>
                      <td>{long ? nf(long, 4) : "—"}</td>
                      <td>{short ? nf(short, 4) : "—"}</td>
                      <td>{BigInt(p.collateral) > 0n ? fromUnits(BigInt(p.collateral), 4) : "—"}</td>
                      <td>{px(mark)}</td>
                      <td className={value >= 0 ? "pos" : "neg"}>{nf(value, 2)}</td>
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
