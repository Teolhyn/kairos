import { fromUnits, prepareFill, submitFill, toUnits, type QuoteResponse } from "@kairos/sdk";
import { TrendingDown, TrendingUp } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Empty, Field, Hint, KV, PageHeader, Panel, Segmented, Stat } from "@/components/kit";
import { PayoffChart } from "@/components/PayoffChart";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { deployment } from "@/lib/deployment";
import { countdown, expiryLabel, nf, pct, px, strike as fmtStrike } from "@/lib/format";
import { pnlAtExpiry, useNow } from "@/lib/hooks";
import { relay, type SeriesView } from "@/lib/relay";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

/** What the taker pays in USDC: premium plus taker fee. */
const totalOf = (q: QuoteResponse) => (Number(q.quote.premium) + Number(q.fee)) / 1e7;

/**
 * A firm quote that costs at most `budget`. The page sizes from an estimated
 * price; when the maker's price is higher, ask once more for a smaller size.
 */
async function quoteWithin(taker: string, seriesId: number, qty: number, budget: number): Promise<QuoteResponse> {
  const ask = (n: number) => relay.quote({ taker, legs: [{ seriesId, amount: toUnits(n.toFixed(4)).toString(), side: "buy" }] });
  const first = await ask(qty);
  if (totalOf(first) <= budget) return first;
  // 0.1% of room for the price to move between the two quotes.
  const smaller = Math.floor(((qty * budget) / totalOf(first)) * 0.999 * 1e4) / 1e4;
  if (smaller > 0) {
    const second = await ask(smaller);
    if (totalOf(second) <= budget) return second;
  }
  throw new Error("The price moved above your budget. Try again.");
}

/**
 * "I think X goes up/down by date D": choose the listed spread whose
 * payoff best matches the view, and show the full risk before trading.
 */
export default function Directional() {
  const { snapshot, wallet, client, act, balances } = useStore();
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const [underlying, setUnderlying] = useState(deployment.underlyings[0]);
  const [dir, setDir] = useState<"up" | "down">("up");
  const [expiry, setExpiry] = useState<number>();
  const [budget, setBudget] = useState("100");
  const [pick, setPick] = useState<number>();
  const [quote, setQuote] = useState<QuoteResponse>();
  // Tick fast only while a quote is counting down.
  const now = useNow(quote ? 1000 : 15_000);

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
  const suggested =
    candidates.reduce<SeriesView | undefined>((best, s) => {
      const ratio = (s.strike2 - s.strike) / Math.max(s.fair, 1e-9);
      const near = Math.abs((dir === "up" ? s.strike : s.strike2) / spot - 1) < 0.08;
      if (!near) return best;
      if (!best) return s;
      return ratio > (best.strike2 - best.strike) / Math.max(best.fair, 1e-9) ? s : best;
    }, undefined) ?? candidates[0];
  const s = candidates.find((c) => c.id === pick) ?? suggested;

  function qtyOf() {
    if (!s) return 0;
    const perUnit = s.fair * 1.02 * 1.003;
    return Math.max(0, Math.floor(((Number(budget) || 0) / perUnit) * 1e4) / 1e4);
  }
  // A quote fixes the size; without one, the size follows the budget and the live price.
  const qty = quote ? Number(quote.quote.legs[0].amount) / 1e7 : qtyOf();
  const cost = s ? (quote ? Number(quote.quote.premium) / 1e7 / qty : s.fair * 1.02) : 0;
  const width = s ? s.strike2 - s.strike : 0;
  const maxLoss = cost * qty * 1.003;
  const maxGain = width * qty * 0.999 - maxLoss;
  const breakeven = s ? (dir === "up" ? s.strike + cost : s.strike2 - cost) : 0;
  const quoteLeft = quote ? quote.quote.valid_until - now : 0;
  const usdc = Number(balances.USDC ?? 0n) / 1e7;
  const needed = Number(budget) || 0;

  const reset = () => (setPick(undefined), setQuote(undefined));

  async function requestQuote() {
    if (!wallet || !s || qty <= 0) return;
    setBusy(true);
    const q = await act(
      "Request quote",
      () => quoteWithin(wallet.address, s.id, qtyOf(), needed),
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
      () => "Spread bought. It's in your portfolio.",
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
    <>
      <PageHeader title="Directional">
        Pick a direction, a date and a budget. Kairos turns the view into a call or put spread: one position with a known worst
        and best case, settled in USDC, that can't be liquidated.
      </PageHeader>

      <div className="grid gap-4 lg:grid-cols-[400px_minmax(0,1fr)]">
        <Panel title="Your view" meta="Settled in USDC" bodyClassName="space-y-4 p-4" className="lg:self-start">
          <Segmented
            value={underlying}
            onChange={(u) => (setUnderlying(u), reset())}
            options={deployment.underlyings.map((u) => ({ value: u, label: u }))}
          />
          <p className="label -mt-2">
            {underlying} spot <span className="num text-foreground">${px(spot)}</span>
          </p>

          <div className="grid grid-cols-2 gap-3">
            {(
              [
                { d: "up", label: "Up", sub: "bull call spread", Icon: TrendingUp, on: "border-up bg-up/10 text-up" },
                { d: "down", label: "Down", sub: "bear put spread", Icon: TrendingDown, on: "border-down bg-down/10 text-down" },
              ] as const
            ).map(({ d, label, sub, Icon, on }) => (
              <button
                key={d}
                onClick={() => (setDir(d), reset())}
                className={cn(
                  "flex flex-col items-start gap-1 rounded-md border p-3 text-left transition-colors",
                  dir === d ? on : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span className="flex items-center gap-2 text-base font-semibold">
                  <Icon className="size-4" /> {label}
                </span>
                <span className="text-xs opacity-80">{sub}</span>
              </button>
            ))}
          </div>

          <Field label="By">
            <Select value={exp ? String(exp) : undefined} onValueChange={(v) => (setExpiry(Number(v)), reset())}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder="No expiries" />
              </SelectTrigger>
              <SelectContent>
                {expiries.map((e) => (
                  <SelectItem key={e} value={String(e)}>
                    {expiryLabel(e)}, in {countdown(e, now)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <Field label="Target range" hint="profit starts → maxes out">
            <Select value={s ? String(s.id) : undefined} onValueChange={(v) => (setPick(Number(v)), setQuote(undefined))}>
              <SelectTrigger className="num w-full">
                <SelectValue placeholder="No spreads listed" />
              </SelectTrigger>
              <SelectContent>
                {candidates.map((c) => (
                  <SelectItem key={c.id} value={String(c.id)} className="num">
                    {fmtStrike(legs(c)[0])} → {fmtStrike(legs(c)[1])}
                    {c.id === suggested?.id && <span className="label">suggested</span>}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <Field label="Budget" hint="USDC, the most you can lose">
            <Input className="num" inputMode="decimal" value={budget} onChange={(e) => (setBudget(e.target.value), setQuote(undefined))} />
          </Field>

          {!wallet ? (
            <Button className="w-full" size="lg" disabled>
              Connect a wallet
            </Button>
          ) : usdc < needed ? (
            <div className="space-y-2">
              <Button className="w-full" size="lg" disabled>
                Not enough USDC
              </Button>
              <Hint>
                You have {nf(usdc, 2)} USDC and need about {nf(needed, 2)}. Open the account menu and choose <b>Get test funds</b>.
              </Hint>
            </div>
          ) : quote && quoteLeft > 0 ? (
            <div className="space-y-3 rounded-md border border-foreground p-3">
              <KV label="Firm quote">{Math.ceil(quoteLeft)}s left</KV>
              <KV label="You pay">{fromUnits(BigInt(quote.quote.premium), 2)} USDC</KV>
              <KV label="Taker fee (0.30%)">{fromUnits(BigInt(quote.fee), 4)} USDC</KV>
              <KV label="You receive" strong>
                {fromUnits(BigInt(quote.quote.legs[0].amount), 2)} spreads
              </KV>
              <Button className="w-full" size="lg" disabled={busy} onClick={fill}>
                {busy ? "Signing and submitting…" : "Buy spread"}
              </Button>
              <Button variant="ghost" className="w-full" onClick={() => setQuote(undefined)}>
                Cancel
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <Button className="w-full" size="lg" disabled={!s || qty <= 0 || busy} onClick={requestQuote}>
                {busy ? "Asking the market maker…" : quote ? "Quote expired, get a new one" : "Get a firm quote"}
              </Button>
              <Hint>A quote is only a price, not a trade. Confirm it within 45 seconds to open the position.</Hint>
            </div>
          )}
        </Panel>

        <Panel
          title={s?.name ?? "Payoff"}
          meta={s && <span className="num">{nf(qty, 2)} spreads, {pct(legs(s)[0] / spot - 1)} → {pct(legs(s)[1] / spot - 1)}</span>}
        >
          {!s ? (
            <Empty>{snapshot ? "No spreads listed for this market yet." : "Loading…"}</Empty>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-4 border-b p-4 sm:grid-cols-4">
                <Stat label="Max loss" tone="down">{nf(maxLoss, 2)}</Stat>
                <Stat label="Max gain" tone="up">{nf(maxGain, 2)}</Stat>
                <Stat label="Payout ratio">{maxLoss > 0 ? `${nf((maxGain + maxLoss) / maxLoss, 1)}×` : "—"}</Stat>
                <Stat label="Break-even">{px(breakeven)}</Stat>
              </div>
              <div className="p-4">
                <PayoffChart
                  pnl={(x) => pnlAtExpiry(s, x, cost, true) * qty}
                  lo={lo}
                  hi={hi}
                  spot={spot}
                  marks={[
                    { at: s.strike, label: "K1" },
                    { at: s.strike2, label: "K2" },
                  ]}
                  height={280}
                  format={(n) => px(n)}
                />
                <div className="mt-3 border-t pt-2">
                  <KV label="Spread width and fair value">
                    {px(width)}, {px(s.fair)} per spread
                  </KV>
                  <KV label="Fees">0.30% taker, 0.10% of the payout</KV>
                </div>
                <Hint className="mt-3">
                  A spread is one series on Kairos: a long option at one strike and a short at the other, settled as a single position.
                  It can't be liquidated or margin-called. At expiry you receive the payout in USDC and owe nothing more.
                </Hint>
              </div>
            </>
          )}
        </Panel>
      </div>
    </>
  );
}
