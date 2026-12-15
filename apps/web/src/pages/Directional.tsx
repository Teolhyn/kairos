import { fromUnits, prepareFill, submitFill, toUnits, type QuoteResponse } from "@kairos/sdk";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { PayoffChart } from "../components/PayoffChart";
import { deployment } from "../lib/deployment";
import { countdown, expiryLabel, nf, pct, px, strike as fmtStrike } from "../lib/format";
import { pnlAtExpiry, useNow } from "../lib/hooks";
import { relay, type SeriesView } from "../lib/relay";
import { useStore } from "../lib/store";

/**
 * "I think X goes up/down by date D": choose the listed spread whose
 * payoff best matches the view, and show the full risk before trading.
 */
export default function Directional() {
  const { snapshot, wallet, client, act, balances } = useStore();
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const now = useNow(1000);
  const [underlying, setUnderlying] = useState(deployment.underlyings[0]);
  const [dir, setDir] = useState<"up" | "down">("up");
  const [expiry, setExpiry] = useState<number>();
  const [budget, setBudget] = useState("100");
  const [pick, setPick] = useState<number>();
  const [quote, setQuote] = useState<QuoteResponse>();

  const spot = snapshot?.spots[underlying] ?? 0;
  const kind = dir === "up" ? 2 : 3;
  const spreads = useMemo(
    () => (snapshot?.series ?? []).filter((s) => s.underlying === underlying && s.kind === kind && s.expiry > now + 60),
    [snapshot, underlying, kind, now],
  );
  const expiries = [...new Set(spreads.map((s) => s.expiry))].sort((a, b) => a - b);
  const exp = expiry && expiries.includes(expiry) ? expiry : expiries[0];
  // Listed in the direction of the move: bull ranges climb, bear ranges fall.
  const candidates = spreads
    .filter((s) => s.expiry === exp)
    .sort((a, b) => (dir === "up" ? a.strike - b.strike : b.strike2 - a.strike2));
  /** A spread's range as the move it pays on: where profit starts → where it is maxed. */
  const legs = (c: { strike: number; strike2: number }) => (dir === "up" ? [c.strike, c.strike2] : [c.strike2, c.strike]);
  // Default: the spread with the best payout ratio that is still near the money.
  const suggested = candidates.reduce<SeriesView | undefined>((best, s) => {
    const ratio = (s.strike2 - s.strike) / Math.max(s.fair, 1e-9);
    const near = Math.abs((dir === "up" ? s.strike : s.strike2) / spot - 1) < 0.08;
    if (!near) return best;
    if (!best) return s;
    return ratio > (best.strike2 - best.strike) / Math.max(best.fair, 1e-9) ? s : best;
  }, undefined) ?? candidates[0];
  const s = candidates.find((c) => c.id === pick) ?? suggested;

  const cost = s ? (quote ? Number(quote.quote.premium) / 1e7 / qtyOf() : s.fair * 1.02) : 0;
  function qtyOf() {
    if (!s) return 0;
    const perUnit = s.fair * 1.02 * 1.003;
    return Math.max(0, Math.floor(((Number(budget) || 0) / perUnit) * 1e4) / 1e4);
  }
  const qty = qtyOf();
  const width = s ? s.strike2 - s.strike : 0;
  const maxLoss = cost * qty * 1.003;
  const maxGain = width * qty * 0.999 - maxLoss;
  const breakeven = s ? (dir === "up" ? s.strike + cost : s.strike2 - cost) : 0;
  const quoteLeft = quote ? quote.quote.valid_until - now : 0;
  const usdc = Number(balances.USDC ?? 0n) / 1e7;
  const needed = Number(budget) || 0;

  async function requestQuote() {
    if (!wallet || !s || qty <= 0) return;
    setBusy(true);
    const q = await act(
      "Request quote",
      () => relay.quote({ taker: wallet.address, legs: [{ seriesId: s.id, amount: toUnits(qty.toFixed(4)).toString(), side: "buy" }] }),
      (r) => `Quote: ${fromUnits(BigInt(r.quote.premium), 4)} USDC, firm for 45s`,
    );
    setBusy(false);
    if (q) setQuote(q);
  }
  async function fill() {
    if (!quote) return;
    setBusy(true);
    const done = await act(
      "Buy spread",
      async () => {
        const json = await prepareFill(client, quote.quote);
        const { tx } = await relay.sign(quote.quote.id, json);
        return submitFill(client, json, tx, quote.quote);
      },
      () => "Position opened · see Portfolio",
    );
    setBusy(false);
    if (done !== undefined) {
      setQuote(undefined);
      navigate("/app/portfolio");
    }
  }

  const lo = s ? Math.max(0, s.strike - width * 2) : 0;
  const hi = s ? s.strike2 + width * 2 : 1;

  return (
    <div className="directional">
      <div className="panel">
        <div className="panel-h">
          <span>Your view</span>
          <span>defined risk · USDC</span>
        </div>
        <div className="panel-b">
          <div className="tabs full" style={{ marginBottom: 14 }}>
            {deployment.underlyings.map((u) => (
              <button key={u} className={u === underlying ? "on" : ""} onClick={() => (setUnderlying(u), setPick(undefined), setQuote(undefined))}>
                {u} <span className="muted">{px(snapshot?.spots[u] ?? 0)}</span>
              </button>
            ))}
          </div>
          <div className="dir-pick">
            <button className={`up ${dir === "up" ? "on" : ""}`} onClick={() => (setDir("up"), setPick(undefined), setQuote(undefined))}>
              <b>Up</b>
              <span>bull call spread</span>
            </button>
            <button className={`down ${dir === "down" ? "on" : ""}`} onClick={() => (setDir("down"), setPick(undefined), setQuote(undefined))}>
              <b>Down</b>
              <span>bear put spread</span>
            </button>
          </div>
          <div className="field">
            <label>By</label>
            <select value={exp ?? ""} onChange={(e) => (setExpiry(Number(e.target.value)), setPick(undefined), setQuote(undefined))}>
              {expiries.map((e) => (
                <option key={e} value={e}>
                  {expiryLabel(e)} · in {countdown(e, now)}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Target range</label>
            <select value={s?.id ?? ""} onChange={(e) => (setPick(Number(e.target.value)), setQuote(undefined))}>
              {candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {fmtStrike(legs(c)[0])} → {fmtStrike(legs(c)[1])} {c.id === suggested?.id ? "· suggested" : ""}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>
              <span>Budget</span>
              <span>USDC · this is your max loss</span>
            </label>
            <input inputMode="decimal" value={budget} onChange={(e) => (setBudget(e.target.value), setQuote(undefined))} />
          </div>
          {!wallet ? (
            <button className="go off" disabled>
              Connect a wallet
            </button>
          ) : usdc < needed ? (
            <>
              <button className="go off" disabled>
                Not enough USDC
              </button>
              <p className="hint" style={{ marginTop: 8 }}>
                You have {nf(usdc, 2)} USDC and need about {nf(needed, 2)}. Open the account menu (top right) and use{" "}
                <b>Add trustlines</b>, then <b>Get test funds</b>.
              </p>
            </>
          ) : quote && quoteLeft > 0 ? (
            <div className="quote-box">
              <div className="kv">
                <span>Step 2 of 2 · firm quote</span>
                <span>{Math.ceil(quoteLeft)}s left</span>
              </div>
              <div className="kv">
                <span>You pay</span>
                <span>{fromUnits(BigInt(quote.quote.premium), 2)} USDC</span>
              </div>
              <div className="kv">
                <span>Taker fee · 0.30%</span>
                <span>{fromUnits(BigInt(quote.fee), 4)} USDC</span>
              </div>
              <div className="kv total">
                <span>You receive</span>
                <span>{fromUnits(BigInt(quote.quote.legs[0].amount), 2)} spreads</span>
              </div>
              <button className="go" style={{ marginTop: 12 }} disabled={busy} onClick={fill}>
                {busy ? "Signing & submitting…" : "Confirm buy"}
              </button>
              <button className="ghost" style={{ marginTop: 8, width: "100%", textAlign: "center", boxSizing: "border-box" }} onClick={() => setQuote(undefined)}>
                cancel
              </button>
            </div>
          ) : (
            <>
              <button className="go" disabled={!s || qty <= 0 || busy} onClick={requestQuote}>
                {busy ? "Asking the market maker…" : quote ? "Quote expired · get a new one" : "Step 1 of 2 · get firm quote"}
              </button>
              <p className="hint" style={{ marginTop: 8 }}>
                A quote is only a price, not a trade. Confirm it within 45 seconds to open the position.
              </p>
            </>
          )}
          <p className="hint" style={{ marginTop: 12 }}>
            A spread is one series on Kairos: a long option at one strike and a short at another, so it settles as a single
            position. It cannot be liquidated or margin-called. At expiry you receive the payout in USDC and pay nothing more.
          </p>
        </div>
      </div>

      <div className="panel">
        {!s ? (
          <div className="empty">{snapshot ? "No spreads listed for this market yet." : "Loading…"}</div>
        ) : (
          <>
            <div className="panel-h">
              <span>{s.name}</span>
              <span>
                {nf(qty, 4)} spreads · {pct(legs(s)[0] / spot - 1)} → {pct(legs(s)[1] / spot - 1)} from spot
              </span>
            </div>
            <div className="dir-numbers">
              <div>
                <small>Max loss</small>
                <b className="neg">{nf(maxLoss, 2)}</b>
              </div>
              <div>
                <small>Max gain</small>
                <b className="pos">{nf(maxGain, 2)}</b>
              </div>
              <div>
                <small>Payout ratio</small>
                <b>{maxLoss > 0 ? `${nf((maxGain + maxLoss) / maxLoss, 1)}×` : "—"}</b>
              </div>
              <div>
                <small>Break-even</small>
                <b>{px(breakeven)}</b>
              </div>
            </div>
            <div className="panel-b">
              <PayoffChart
                theme="dark"
                pnl={(x) => pnlAtExpiry(s, x, cost, true) * qty}
                lo={lo}
                hi={hi}
                spot={spot}
                marks={[
                  { at: s.strike, label: "K1" },
                  { at: s.strike2, label: "K2" },
                ]}
                height={300}
                format={(n) => px(n)}
              />
              <div className="kv">
                <span>Spread width · fair value</span>
                <span>{px(width)} · {px(s.fair)} per spread</span>
              </div>
              <div className="kv">
                <span>Fees</span>
                <span>0.30% taker on the premium · 0.10% on the payout</span>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
