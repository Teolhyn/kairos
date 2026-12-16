import { OptionKind, fromUnits, pickSeries, toUnits, type UserPosition } from "@kairos/sdk";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AuctionBuyForm } from "@/components/AuctionBuy";
import { AuctionChart } from "@/components/AuctionChart";
import { Field, Hint, KV, PageHeader, Panel, Segmented, Stat } from "@/components/kit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { countdown, expiryLabel, nf, pct, px } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import { fmtDuration, fmtMultiple, fmtPath, fmtVol, guardNote, priceAt, soldShare, usdOf, valueMultiple } from "@/lib/auction";
import { relay, type AuctionView, type VaultRow } from "@/lib/relay";
import { bal, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

const n7 = (v: string | bigint | number | undefined) => Number(v ?? 0) / 1e7;

/** Realized APR from on-chain round history: compounded pps growth, annualized. */
function realizedApr(v: VaultRow): number | undefined {
  const h = v.history;
  if (!h.length) return undefined;
  const first = h[h.length - 1];
  const last = h[0];
  const ordered = Number(first.started_at) <= Number(last.started_at) ? [first, last] : [last, first];
  const growth = n7(ordered[1].pps_end) / n7(ordered[0].pps_start);
  const secs = Number(ordered[1].expiry) - Number(ordered[0].started_at);
  if (secs <= 0) return undefined;
  return Math.pow(growth, (365 * 86_400) / secs) - 1;
}

export default function Vaults() {
  const { tick } = useStore();
  const [vaults, setVaults] = useState<VaultRow[]>();
  useEffect(() => {
    let live = true;
    const load = () => relay.vaults().then((v) => live && setVaults(v)).catch(() => undefined);
    load();
    const t = setInterval(load, 20_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [tick]);

  return (
    <>
      <PageHeader title="Vaults">
        Each vault writes out-of-the-money options against its deposits and sells them in an on-chain auction every round. The
        vault values its option on-chain from the oracle price and the volatility it measures in the oracle's recent history, then
        auctions it from above that value to below it; anyone can buy. The premium is the yield. Deposits and withdrawals made during a
        live round are queued until the round settles.{" "}
        <Link to="/docs/yield" className="text-foreground underline underline-offset-4">
          How the yield works
        </Link>
      </PageHeader>
      <div className="space-y-4">
        {!vaults
          ? [0, 1, 2].map((i) => <Skeleton key={i} className="h-72 rounded-md" />)
          : vaults.map((v) => <VaultCard key={v.id} v={v} />)}
      </div>
    </>
  );
}

/** The price ticking every second, without re-rendering the card. */
function LivePrice({ a, spot }: { a: AuctionView; spot: number }) {
  const now = useNow(1000);
  const raw = priceAt(a, now);
  const p = n7(raw);
  const usd = usdOf(a, p, spot);
  const m = valueMultiple(a, raw);
  return (
    <span className="num">
      {p.toFixed(6)} {a.asset}
      {a.asset !== "USDC" && <span className="text-muted-foreground"> ≈ {px(usd)}</span>}
      {m !== undefined && <span className="text-muted-foreground"> · {fmtMultiple(m)}</span>}
    </span>
  );
}

function FloorIn({ a }: { a: AuctionView }) {
  const now = useNow(1000);
  const left = a.auctionStart + a.auctionSecs - now;
  return <span className="num">{left > 0 ? fmtDuration(left) : "At floor"}</span>;
}

function VaultCard({ v }: { v: VaultRow }) {
  const { wallet, client, act, balances, snapshot, tick } = useStore();
  const now = useNow(10_000);
  const [pos, setPos] = useState<UserPosition>();
  const [amount, setAmount] = useState("");
  const [mode, setMode] = useState<"deposit" | "withdraw" | "buy">("deposit");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!wallet) return setPos(undefined);
    client.vaultPosition(v.id, wallet.address).then(setPos).catch(() => undefined);
  }, [wallet, client, v.id, tick]);

  const spot = snapshot?.spots[v.underlying] ?? 0;
  const usd = v.asset === "USDC" ? 1 : snapshot?.spots[v.asset] ?? 0;
  const tvl = n7(v.info.total_assets);
  const apr = realizedApr(v);
  const round = v.info.round_active ? v.round ?? undefined : undefined;
  const auction = round ? v.auction ?? undefined : undefined;
  const selling = auction?.guard === "open";
  const series = round ? snapshot?.series.find((s) => s.id === round.series_id) : undefined;
  const p = v.info.params;
  const cutoff = Number(p.min_expiry_secs);
  const canSettle = !!round && now >= Number(round.expiry) + 90;
  const kind = v.strategy === "call" ? OptionKind.Call : OptionKind.Put;
  const nextSeries =
    !round && tvl > 0 && snapshot && spot
      ? pickSeries(
          snapshot.series.map((s) => ({ ...s, strike: toUnits(s.strike.toFixed(7)), strike2: toUnits(s.strike2.toFixed(7)) })),
          v.underlying,
          kind,
          spot,
          { minOtmBps: p.min_otm_bps, maxOtmBps: p.max_otm_bps, minTte: cutoff + Number(p.auction_secs), maxTte: Number(p.max_expiry_secs) },
          now,
        )
      : undefined;
  const lastRounds = [...v.history].reverse().slice(-24);
  const maxP = Math.max(1e-9, ...lastRounds.map((h) => Math.abs(n7(h.premium) - n7(h.loss))));
  const maxIn = mode === "deposit" ? bal(balances, v.asset, 7).replace(/,/g, "") : fromUnits(BigInt(pos?.shares ?? 0n));
  const m = mode === "buy" && !auction ? "deposit" : mode;

  const submit = async () => {
    const units = toUnits(amount || "0");
    if (units <= 0n) return;
    setBusy(true);
    if (m === "deposit") {
      await act(`Deposit ${amount} ${v.asset}`, () => client.vaultDeposit(v.id, units), () => (round ? "Deposit queued for the next round" : "Deposited"));
    } else {
      await act(`Withdraw ${amount} shares`, () => client.vaultWithdraw(v.id, units), () => (round ? "Withdrawal queued until the round settles" : "Withdrawn"));
    }
    setBusy(false);
    setAmount("");
  };

  const status = !round
    ? "Idle"
    : auction?.guard === "sold_out"
      ? `Round ${round.index} live · sold out`
      : `Auction live · ${pct(auction ? soldShare(auction) : 0, 0)} sold`;
  const note = auction ? guardNote(auction, spot, fmtDuration(cutoff)) : undefined;
  const anyone = <span className="text-muted-foreground">Anyone can do this; the vault bot usually does it first.</span>;

  return (
    <Panel className="lg:grid lg:grid-cols-[1fr_1.3fr_1fr] lg:divide-x" bodyClassName="contents">
      {/* Strategy */}
      <div className="space-y-3 border-b p-4 sm:p-5 lg:border-b-0" id={v.id}>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">{v.strategy === "call" ? "Covered call" : "Cash-secured put"}</Badge>
          <Badge variant="secondary">{v.asset}</Badge>
        </div>
        <h2 className="text-2xl font-medium tracking-[-0.03em]">{v.name}</h2>
        <div className="flex items-center gap-1.5 text-sm">
          {round && <span className="size-1.5 rounded-full bg-up" />}
          <span className={round ? "text-foreground" : "text-muted-foreground"}>{status}</span>
        </div>
        <Hint>
          {v.strategy === "call"
            ? `Holds ${v.asset} and auctions calls ${p.min_otm_bps / 100}–${p.max_otm_bps / 100}% above spot. It earns premium in ${v.asset} and gives up any rally beyond the strike.`
            : `Holds USDC and auctions ${v.underlying} puts ${p.min_otm_bps / 100}–${p.max_otm_bps / 100}% below spot. It earns premium in USDC and buys ${v.underlying} at the strike if the price falls below it.`}
        </Hint>
        <div>
          <div className={cn("num text-5xl font-medium tracking-[-0.05em]", apr !== undefined ? "text-up" : "text-faint")}>{apr !== undefined ? pct(apr) : "–"}</div>
          <div className="text-xs text-muted-foreground">realized APR over {v.history.length} rounds</div>
        </div>
      </div>

      {/* State */}
      <div className="space-y-4 border-b p-4 sm:p-5 lg:border-b-0">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Stat label="TVL">{nf(tvl, 2)}</Stat>
          <Stat label="≈ USD">${nf(tvl * usd, 0)}</Stat>
          <Stat label="Share price">{n7(v.info.pps).toFixed(4)}</Stat>
          <Stat label="Queued">{nf(n7(v.info.pending_deposits), 2)}</Stat>
        </div>
        {round && auction ? (
          <div>
            <div className="bg-grid rounded-md border border-rule px-2 pt-2">
              <AuctionChart a={auction} sales={v.sales} digits={6} />
            </div>
            <div className="mt-2">
              <KV label={`Round #${round.index}`}>
                {v.underlying} {px(n7(round.strike))} {v.strategy === "call" ? "call" : "put"}, {expiryLabel(Number(round.expiry))}
              </KV>
              <KV label="Price now">
                <LivePrice a={auction} spot={spot} />
              </KV>
              <KV label="Option value">
                <span className="num">
                  {n7(BigInt(auction.value)).toFixed(6)} {v.asset}
                  <span className="text-muted-foreground">
                    {" "}· {fmtVol(auction)} measured on-chain
                  </span>
                </span>
              </KV>
              <KV label="Auction">
                <span className="text-muted-foreground">{fmtPath(auction)}</span>
              </KV>
              <KV label="Sold">
                <span className="num">
                  {nf(n7(round.sold), 2)} / {nf(n7(round.size), 2)}
                </span>
              </KV>
              <div className="my-1 h-px bg-rule">
                <div className="h-px bg-up" style={{ width: `${soldShare(auction) * 100}%` }} />
              </div>
              <KV label="Premium earned">
                <span className="text-up">
                  +{nf(n7(round.premium), 4)} {v.asset}
                </span>
              </KV>
              <KV label="Floor in">
                <FloorIn a={auction} />
              </KV>
              <KV label="Strike from spot, settles in">
                {spot ? pct(n7(round.strike) / spot - 1) : "—"}, {countdown(Number(round.expiry), now)}
              </KV>
            </div>
          </div>
        ) : (
          <p className="border-t border-dashed pt-3 text-sm text-muted-foreground">Idle between rounds: deposits and withdrawals are instant.</p>
        )}
        <div>
          <div className="label mb-2">Net premium per round</div>
          <div className="flex h-12 items-end gap-1">
            {lastRounds.length === 0 ? (
              <span className="text-xs text-muted-foreground">No completed rounds yet.</span>
            ) : (
              lastRounds.map((h) => {
                const net = n7(h.premium) - n7(h.loss);
                const sold = Number(h.size) > 0 ? Number(h.sold) / Number(h.size) : 0;
                const avg = Number(h.sold) > 0 ? Number(h.proceeds) / Number(h.sold) : 0;
                return (
                  <i
                    key={h.index}
                    className={cn("w-2.5 rounded-sm", net < 0 ? "bg-down" : "bg-up")}
                    style={{ height: `${Math.max(10, (Math.abs(net) / maxP) * 100)}%` }}
                    title={`#${h.index}: sold ${pct(sold, 0)} at avg ${avg.toFixed(6)}, premium ${n7(h.premium).toFixed(4)}, paid out ${n7(h.loss).toFixed(4)}`}
                  />
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Deposit / withdraw / buy */}
      <div className="space-y-3 p-4 sm:p-5">
        <Segmented
          value={m}
          onChange={(x) => (setMode(x), setAmount(""))}
          options={[
            { value: "deposit", label: "Deposit" },
            { value: "withdraw", label: "Withdraw" },
            ...(auction ? [{ value: "buy" as const, label: "Buy options" }] : []),
          ]}
        />
        {m === "buy" && auction ? (
          selling ? (
            <AuctionBuyForm a={auction} series={series} spot={spot} />
          ) : (
            <div className="space-y-3">
              <p className="text-sm">{note}</p>
              {auction.guard === "spot_moved" && (
                <>
                  <Button variant="outline" className="w-full" disabled={!wallet} onClick={() => act("Re-price auction", () => client.vaultReprice(v.id))}>
                    Re-price auction
                  </Button>
                  <Hint>{anyone}</Hint>
                </>
              )}
            </div>
          )
        ) : (
          <>
            <Field
              label={m === "deposit" ? v.asset : "Shares"}
              hint={
                <button className="underline-offset-2 hover:underline" onClick={() => setAmount(maxIn)}>
                  max {m === "deposit" ? bal(balances, v.asset, 2) : fromUnits(BigInt(pos?.shares ?? 0n), 4)}
                </button>
              }
            >
              <Input className="num" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <Button className="w-full" size="lg" disabled={!wallet || busy || !(Number(amount) > 0)} onClick={submit}>
              {!wallet ? "Connect a wallet" : m === "deposit" ? (round ? "Queue deposit" : "Deposit") : round ? "Queue withdrawal" : "Withdraw"}
            </Button>
          </>
        )}

        {/* Steps anyone can take when the bot has not. */}
        {nextSeries && (
          <div className="space-y-1.5 border-t pt-3">
            <p className="text-sm">
              No round live. Next: {v.underlying} {px(Number(nextSeries.strike) / 1e7)} {v.strategy}, {expiryLabel(nextSeries.expiry)}.
            </p>
            <Button variant="outline" className="w-full" disabled={!wallet} onClick={() => act("Start round", () => client.vaultStart(v.id, nextSeries.id), () => "Auction started")}>
              Start round
            </Button>
            <Hint>{anyone}</Hint>
          </div>
        )}
        {canSettle && (
          <div className="space-y-1.5 border-t pt-3">
            <Button variant="outline" className="w-full" disabled={!wallet} onClick={() => act("Settle round", () => client.vaultSettle(v.id), () => "Round settled")}>
              Settle round
            </Button>
            <Hint>{anyone}</Hint>
          </div>
        )}

        {pos && (
          <div className="border-t pt-2">
            <KV label="Your shares">{fromUnits(BigInt(pos.shares), 4)}</KV>
            <KV label="Value">
              {fromUnits(BigInt(pos.assets), 4)} {v.asset}
            </KV>
            {BigInt(pos.pending_deposit) > 0n && (
              <KV label="Queued deposit">
                {fromUnits(BigInt(pos.pending_deposit), 4)}{" "}
                <Button variant="link" size="sm" className="h-auto p-0" onClick={() => act("Cancel deposit", () => client.vaultCancelDeposit(v.id))}>
                  cancel
                </Button>
              </KV>
            )}
            {BigInt(pos.queued_shares) > 0n && <KV label="Queued withdrawal">{fromUnits(BigInt(pos.queued_shares), 4)} shares</KV>}
            {BigInt(pos.claimable) > 0n && (
              <KV label="Claimable">
                {fromUnits(BigInt(pos.claimable), 4)}{" "}
                <Button variant="link" size="sm" className="h-auto p-0" onClick={() => act("Claim", () => client.vaultClaim(v.id))}>
                  claim
                </Button>
              </KV>
            )}
          </div>
        )}
        {m !== "buy" && <Hint>Fee: 10% of the premium earned. No deposit, withdrawal or management fees.</Hint>}
      </div>
    </Panel>
  );
}
