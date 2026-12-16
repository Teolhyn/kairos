/**
 * Buying from a vault auction: a hook with the exact cost math (shared by the
 * Vaults page and the Trade ticket) and the Vaults page's buy form.
 */
import { fee as feeOf, fromUnits, premium as premiumOf, toUnits } from "@kairos/sdk";
import { useState } from "react";
import { Field, Hint, KV } from "@/components/kit";
import { PayoffChart } from "@/components/PayoffChart";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fairMultiple, fmtMultiple, priceAt, richNote, usdOf } from "@/lib/auction";
import { nf, px } from "@/lib/format";
import { pnlAtExpiry, useNow } from "@/lib/hooks";
import type { AuctionView, SeriesView } from "@/lib/relay";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

const TAKER_BPS = 30;
/**
 * The offer is the auction's price this many seconds ago. The price only
 * falls, so the offer is still at least the auction's price when the
 * transaction lands, even with some clock skew; the buyer overpays by at
 * most this much of the decay.
 */
const LEAD_SECS = 20;
const n7 = (v: bigint) => Number(v) / 1e7;
const units = (s: string) => {
  try {
    return toUnits(s || "0");
  } catch {
    return 0n;
  }
};

/** Live cost of buying `size` options from `a`, with the checks the vault will make. */
export function useAuctionBuy(a: AuctionView | undefined, size: string) {
  const { client, act, balances, wallet } = useStore();
  // Ticks only while an auction is in view.
  const now = useNow(a ? 1000 : 60_000);
  const [busy, setBusy] = useState(false);
  // The exact price per option the buyer offers and pays.
  const price = a ? priceAt(a, Math.max(a.auctionStart, now - LEAD_SECS)) : 0n;
  const amount = units(size);
  const cost = a && amount > 0n ? premiumOf(price, amount, "up") : 0n;
  const fee = feeOf(cost, TAKER_BPS);
  const remaining = a ? BigInt(a.remaining) : 0n;
  const minFill = a ? BigInt(a.minFill) : 0n;
  const held = a ? (balances[a.asset] ?? 0n) : 0n;
  const problem = !a
    ? "No auction"
    : a.guard !== "open"
      ? "Auction paused"
      : amount <= 0n
        ? undefined
        : amount > remaining
          ? `Only ${fromUnits(remaining, 4)} left`
          : amount < minFill && amount !== remaining
            ? `Minimum ${fromUnits(minFill, 2)} options (1% of the round), or the whole remainder`
            : wallet && cost + fee > held
              ? `Not enough ${a.asset}: covered-call auctions are paid in ${a.asset}`
              : undefined;
  const buy = async () => {
    if (!a || problem || amount <= 0n) return;
    setBusy(true);
    await act(
      `Buy ${fromUnits(amount, 4)} from ${a.vaultName}`,
      () => client.vaultBuy(a.vaultId, amount, price),
      () => "Bought. The options are in your portfolio.",
    );
    setBusy(false);
  };
  return { price, amount, cost, fee, total: cost + fee, remaining, minFill, problem, busy, buy };
}

/** The Vaults page's buy form. */
export function AuctionBuyForm({ a, series, spot }: { a: AuctionView; series?: SeriesView; spot: number }) {
  const { wallet } = useStore();
  const [size, setSize] = useState("");
  const b = useAuctionBuy(a, size);
  const kind = a.strategy === "call" ? "calls" : "puts";
  const qty = n7(b.amount);
  const priceUsd = usdOf(a, n7(b.price), spot);
  const maxQty = fromUnits(b.remaining, 4).replace(/,/g, "");
  const multiple = fairMultiple(priceUsd, series?.fair);
  const rich = richNote(multiple);

  return (
    <div className="space-y-3">
      <Field
        label="Options"
        hint={
          <button className="underline-offset-2 hover:underline" onClick={() => setSize(maxQty)}>
            max {fromUnits(b.remaining, 2)}
          </button>
        }
      >
        <Input className="num" inputMode="decimal" placeholder="0.00" value={size} onChange={(e) => setSize(e.target.value)} />
      </Field>
      <div>
        <KV label="Price per option">
          <span className="num">
            {fromUnits(b.price, 6)} {a.asset}
            {a.asset !== "USDC" && <span className="text-muted-foreground"> ≈ {px(priceUsd)} USDC</span>}
          </span>
        </KV>
        {series?.fair ? (
          <KV label="Model fair value">
            <span className="num">
              {px(series.fair)} USDC <span className={rich ? "text-down" : "text-muted-foreground"}>· {fmtMultiple(multiple)}</span>
            </span>
          </KV>
        ) : null}
        <KV label="Cost">{b.cost ? `${fromUnits(b.cost, 4)} ${a.asset}` : "—"}</KV>
        <KV label="Taker fee (0.30%)">{b.cost ? fromUnits(b.fee, 4) : "—"}</KV>
        <KV label="You pay" strong>
          {b.cost ? `${fromUnits(b.total, 4)} ${a.asset}` : "—"}
        </KV>
      </div>
      {series && qty > 0 && (
        <div className="bg-grid rounded-md border border-rule px-2 pt-1">
          <PayoffChart
            pnl={(s) => pnlAtExpiry(series, s, priceUsd, true) * qty}
            lo={Math.max(0, series.strike * 0.7)}
            hi={series.strike * 1.3}
            spot={spot}
            marks={[{ at: series.strike, label: "K" }]}
            height={130}
            format={(n) => px(n)}
            formatPnl={(n) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(2)} USD`}
          />
        </div>
      )}
      <Button
        className={cn("w-full bg-up text-black hover:bg-up/90")}
        size="lg"
        disabled={!wallet || b.busy || b.amount <= 0n || !!b.problem}
        onClick={b.buy}
      >
        {!wallet ? "Connect a wallet" : b.amount > 0n ? `Buy ${nf(qty, qty < 10 ? 4 : 2)} ${kind} for ${fromUnits(b.total, 4)} ${a.asset}` : `Buy ${kind}`}
      </Button>
      {rich && <Hint className="text-down">{rich}</Hint>}
      {b.problem && b.amount > 0n ? <Hint className="text-down">{b.problem}</Hint> : (
        <Hint>
          Written against the vault's {a.asset} and minted to you. You pay exactly this price, fixed when you sign (the auction's price
          {" "}{LEAD_SECS}s ago, so it is still valid when your transaction lands), plus the 0.30% taker fee. If the auction restarts
          higher meanwhile, the buy fails and costs nothing.
        </Hint>
      )}
    </div>
  );
}
