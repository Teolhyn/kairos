import { Side, TimeInForce, fromUnits, prepareFill, submitFill, toUnits, type Level, type QuoteResponse } from "@kairos/sdk";
import { ChevronUp } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Empty, Field, Hint, KV, Panel, Segmented } from "@/components/kit";
import { useAuctionBuy } from "@/components/AuctionBuy";
import { PayoffChart } from "@/components/PayoffChart";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { deployment } from "@/lib/deployment";
import { countdown, expiryLabel, nf, pct, px, strike as fmtStrike } from "@/lib/format";
import { isVanilla, maxPayout, pnlAtExpiry, useAccount, useMediaQuery, useNow } from "@/lib/hooks";
import { GOOD_MULTIPLE, fmtMultiple, fmtVol, guardShort, usdOf, valueMultiple } from "@/lib/auction";
import { relay, type AuctionView, type SeriesView } from "@/lib/relay";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

const TICK = 0.0001;
const TAKER_BPS = 30;

type Venue = "book" | "rfq" | "vault";
type Pick = { id: number; side: "buy" | "sell" };

const kindLabel = (s: SeriesView) => (s.kind === 0 ? "Call" : s.kind === 1 ? "Put" : s.kind === 2 ? "Bull call spread" : "Bear put spread");

export default function Trade() {
  const { snapshot } = useStore();
  const now = useNow(5000);
  const wide = useMediaQuery("(min-width: 1024px)");
  const [underlying, setUnderlying] = useState(deployment.underlyings[0]);
  const [expiry, setExpiry] = useState<number>();
  const [selected, setSelected] = useState<Pick>();
  const [sheet, setSheet] = useState(false);

  const live = useMemo(
    () => (snapshot?.series ?? []).filter((s) => s.underlying === underlying && s.expiry > now),
    [snapshot, underlying, now],
  );
  const expiries = useMemo(() => [...new Set(live.map((s) => s.expiry))].sort((a, b) => a - b), [live]);
  const exp = expiry && expiries.includes(expiry) ? expiry : expiries[0];
  const atExpiry = live.filter((s) => s.expiry === exp);
  const spot = snapshot?.spots[underlying] ?? 0;
  const series = snapshot?.series.find((s) => s.id === selected?.id);

  // On small screens, picking a price opens the ticket as a bottom sheet.
  const pick = (p: Pick) => {
    setSelected(p);
    if (!wide) setSheet(true);
  };

  // Deep link from Portfolio: /app/trade?series=12&side=sell
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const id = Number(params.get("series"));
    const target = snapshot?.series.find((s) => s.id === id);
    if (!target) return;
    setUnderlying(target.underlying);
    setExpiry(target.expiry);
    pick({ id: target.id, side: params.get("side") === "sell" ? "sell" : "buy" });
    setParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot, params, setParams]);

  // Default selection: the nearest-the-money call. Never over a pending deep link,
  // which lands in the same commit and would otherwise be overwritten.
  useEffect(() => {
    if (params.get("series")) return;
    if (series && series.underlying === underlying && series.expiry === exp) return;
    const calls = atExpiry.filter((s) => s.kind === 0);
    if (!calls.length) return;
    const atm = calls.reduce((a, b) => (Math.abs(b.strike - spot) < Math.abs(a.strike - spot) ? b : a));
    setSelected({ id: atm.id, side: "buy" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [underlying, exp, atExpiry.length]);

  const ticket = series && selected && (
    <Ticket
      key={series.id}
      series={series}
      spot={snapshot?.spots[series.underlying] ?? 0}
      side={selected.side}
      onSide={(side) => setSelected({ id: series.id, side })}
    />
  );

  return (
    <div className="grid grid-cols-1 gap-4 pb-20 lg:grid-cols-[minmax(0,1fr)_380px] lg:pb-0">
      <div className="min-w-0 space-y-4">
        {/* Market bar */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            <Segmented
              className="w-auto"
              value={underlying}
              onChange={(u) => (setUnderlying(u), setExpiry(undefined))}
              options={deployment.underlyings.map((u) => ({ value: u, label: u, className: "px-3" }))}
            />
            <div>
              <div className="num text-2xl leading-none font-medium">{px(spot)}</div>
              <div className="label mt-1.5">oracle, USDC</div>
            </div>
          </div>
          <div className="scrollbar-none -mx-3 flex gap-2 overflow-x-auto px-3 sm:mx-0 sm:ml-auto sm:px-0">
            {expiries.map((e) => (
              <button
                key={e}
                onClick={() => setExpiry(e)}
                className={cn(
                  "shrink-0 rounded-md border px-3 py-1.5 text-left whitespace-nowrap transition-colors",
                  e === exp ? "border-foreground text-foreground" : "border-border text-muted-foreground hover:border-input hover:text-foreground",
                )}
              >
                <span className="block text-[13px] font-medium">{expiryLabel(e)}</span>
                <span className="label block">{countdown(e, now)}</span>
              </button>
            ))}
          </div>
        </div>

        <Panel title={`${underlying} option chain`} meta={<span className="hidden sm:inline">bid sells, ask buys</span>}>
          {atExpiry.length === 0 ? (
            <Empty>{snapshot ? "No live series for this expiry yet. The keeper lists ladders every minute." : "Loading market…"}</Empty>
          ) : (
            <Chain series={atExpiry} spot={spot} selected={selected} onPick={pick} />
          )}
        </Panel>

        <div className="grid gap-4 md:grid-cols-2">
          <Spreads series={atExpiry.filter((s) => !isVanilla(s))} selected={selected} onPick={pick} />
          {series ? <Depth series={series} /> : <Panel title="Order book"><Empty>Pick a series.</Empty></Panel>}
        </div>
      </div>

      {wide ? (
        <aside className="space-y-4 lg:sticky lg:top-20 lg:self-start">{ticket ?? <Panel><Empty>Pick a series from the chain.</Empty></Panel>}</aside>
      ) : (
        <>
          {series && selected && !sheet && (
            <button
              onClick={() => setSheet(true)}
              className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+4.25rem)] z-30 flex items-center justify-between rounded-md bg-foreground px-4 py-3 text-left text-background md:bottom-4"
            >
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">{series.name}</span>
                <span className="num text-xs text-black/60">
                  {selected.side === "buy" ? "Buy at" : "Sell at"} {px(selected.side === "buy" ? series.ask : series.bid)}
                </span>
              </span>
              <span className="flex items-center gap-1 text-sm font-medium">
                Trade <ChevronUp className="size-4" />
              </span>
            </button>
          )}
          <Drawer open={sheet} onOpenChange={setSheet}>
            <DrawerContent className="max-h-[92dvh]">
              <DrawerHeader className="sr-only">
                <DrawerTitle>{series?.name ?? "Trade"}</DrawerTitle>
                <DrawerDescription>Order ticket</DrawerDescription>
              </DrawerHeader>
              <div className="space-y-4 overflow-y-auto px-3 pb-[calc(env(safe-area-inset-bottom)+1rem)]">{ticket}</div>
            </DrawerContent>
          </Drawer>
        </>
      )}
    </div>
  );
}

// ---- chain ------------------------------------------------------------------------

function Quote({ s, side, selected, onPick }: { s?: SeriesView; side: "buy" | "sell"; selected?: Pick; onPick: (p: Pick) => void }) {
  const { snapshot } = useStore();
  if (!s) return <span className="text-faint">–</span>;
  const v = side === "buy" ? s.ask : s.bid;
  const on = selected?.id === s.id && selected.side === side;
  const auction = side === "buy" ? snapshot?.auctions?.find((a) => a.seriesId === s.id && a.guard === "open") : undefined;
  const button = (
    <button
      onClick={() => onPick({ id: s.id, side })}
      title={side === "buy" ? "Buy at the ask" : "Sell at the bid"}
      className={cn(
        "num min-w-16 rounded-[3px] px-2 py-1 text-right transition-colors",
        side === "buy" ? "text-down hover:bg-down/15" : "text-up hover:bg-up/15",
        on && (side === "buy" ? "bg-down! text-black" : "bg-up! text-black"),
      )}
    >
      {v ? px(v) : "—"}
    </button>
  );
  if (!auction) return button;
  const p = Number(auction.price) / 1e7;
  const usd = usdOf(auction, p, snapshot?.spots[s.underlying] ?? 0);
  return (
    <span className="inline-flex items-center gap-1">
      {button}
      <button
        onClick={() => onPick({ id: s.id, side })}
        className="num text-[10px] font-semibold text-up"
        title={`${auction.vaultName} auction: ${p.toFixed(6)} ${auction.asset} (≈ ${px(usd)} USDC, ${fmtMultiple(valueMultiple(auction, BigInt(auction.price)))}), ${(Number(auction.remaining) / 1e7).toLocaleString("en-US")} left`}
      >
        V
      </button>
    </span>
  );
}

function Chain({ series, spot, selected, onPick }: { series: SeriesView[]; spot: number; selected?: Pick; onPick: (p: Pick) => void }) {
  const [mobileKind, setMobileKind] = useState<"call" | "put">("call");
  const strikes = [...new Set(series.filter(isVanilla).map((s) => s.strike))].sort((a, b) => a - b);
  // Spot sits between two strikes: a divider row marks it in the ladder.
  const spotAfter = strikes.findIndex((k) => k > spot);
  const SpotRow = ({ cols }: { cols: number }) => (
    <TableRow className="border-0 hover:bg-transparent">
      <TableCell colSpan={cols} className="h-0 p-0">
        <div className="relative flex items-center">
          <span className="h-px flex-1 bg-foreground/60" />
          <span className="num border border-foreground/60 px-2 py-0.5 text-[11px]">spot {px(spot)}</span>
          <span className="h-px flex-1 bg-foreground/60" />
        </div>
      </TableCell>
    </TableRow>
  );
  const find = (kind: number, k: number) => series.find((s) => s.kind === kind && s.strike === k);
  const th = "label h-9 px-2 text-right font-normal";
  const td = "px-2 py-1 text-right";

  return (
    <>
      {/* md and up: calls | strike | puts */}
      <Table className="hidden md:table">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead colSpan={5} className={cn(th, "text-center")}>Calls</TableHead>
            <TableHead className={th} />
            <TableHead colSpan={5} className={cn(th, "text-center")}>Puts</TableHead>
          </TableRow>
          <TableRow className="hover:bg-transparent">
            {["IV", "Δ", "OI", "Bid", "Ask"].map((h) => <TableHead key={`c${h}`} className={th}>{h}</TableHead>)}
            <TableHead className={cn(th, "text-center")}>Strike</TableHead>
            {["Bid", "Ask", "OI", "Δ", "IV"].map((h) => <TableHead key={`p${h}`} className={th}>{h}</TableHead>)}
          </TableRow>
        </TableHeader>
        <TableBody>
          {strikes.map((k, i) => {
            const c = find(0, k);
            const p = find(1, k);
            return (
              <Fragment key={k}>
                {i === spotAfter && <SpotRow cols={11} />}
                <TableRow className="border-rule hover:bg-accent">
                  <TableCell className={cn(td, "num text-muted-foreground")}>{c ? pct(c.iv, 0) : ""}</TableCell>
                  <TableCell className={cn(td, "num")}>{c ? c.delta.toFixed(2) : ""}</TableCell>
                  <TableCell className={cn(td, "num text-muted-foreground")}>{c ? nf(c.openInterest, 0) : ""}</TableCell>
                  <TableCell className={td}><Quote s={c} side="sell" selected={selected} onPick={onPick} /></TableCell>
                  <TableCell className={td}><Quote s={c} side="buy" selected={selected} onPick={onPick} /></TableCell>
                  <TableCell className="num border-x border-rule px-4 text-center font-medium">{fmtStrike(k)}</TableCell>
                  <TableCell className={td}><Quote s={p} side="sell" selected={selected} onPick={onPick} /></TableCell>
                  <TableCell className={td}><Quote s={p} side="buy" selected={selected} onPick={onPick} /></TableCell>
                  <TableCell className={cn(td, "num text-muted-foreground")}>{p ? nf(p.openInterest, 0) : ""}</TableCell>
                  <TableCell className={cn(td, "num")}>{p ? p.delta.toFixed(2) : ""}</TableCell>
                  <TableCell className={cn(td, "num text-muted-foreground")}>{p ? pct(p.iv, 0) : ""}</TableCell>
                </TableRow>
              </Fragment>
            );
          })}
          {spotAfter === -1 && <SpotRow cols={11} />}
        </TableBody>
      </Table>

      {/* Phones: one side at a time */}
      <div className="md:hidden">
        <div className="px-4 pt-3">
          <Segmented
            variant="line"
            value={mobileKind}
            onChange={setMobileKind}
            options={[
              { value: "call", label: "Calls" },
              { value: "put", label: "Puts" },
            ]}
          />
        </div>
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className={cn(th, "pl-3 text-left")}>Strike, IV</TableHead>
              <TableHead className={th}>Δ</TableHead>
              <TableHead className={th}>Bid</TableHead>
              <TableHead className={th}>Ask</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {strikes.map((k, i) => {
              const s = find(mobileKind === "call" ? 0 : 1, k);
              return (
                <Fragment key={k}>
                  {i === spotAfter && <SpotRow cols={4} />}
                  <TableRow className="border-rule">
                    <TableCell className="num px-3 py-1.5 font-medium">
                      {fmtStrike(k)}
                      {s && <span className="ml-2 text-[11px] font-normal text-muted-foreground">{pct(s.iv, 0)}</span>}
                    </TableCell>
                    <TableCell className={cn(td, "num text-muted-foreground")}>{s ? s.delta.toFixed(2) : ""}</TableCell>
                    <TableCell className={td}><Quote s={s} side="sell" selected={selected} onPick={onPick} /></TableCell>
                    <TableCell className={td}><Quote s={s} side="buy" selected={selected} onPick={onPick} /></TableCell>
                  </TableRow>
                </Fragment>
              );
            })}
            {spotAfter === -1 && <SpotRow cols={4} />}
          </TableBody>
        </Table>
      </div>
    </>
  );
}

function Spreads({ series, selected, onPick }: { series: SeriesView[]; selected?: Pick; onPick: (p: Pick) => void }) {
  return (
    <Panel title="Spreads" meta="Traded over RFQ">
      {series.length === 0 ? (
        <Empty>No spreads listed for this expiry.</Empty>
      ) : (
        <ul className="divide-y divide-rule">
          {series.map((s) => (
            <li key={s.id}>
              <button
                onClick={() => onPick({ id: s.id, side: "buy" })}
                className={cn(
                  "relative flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-sm transition-colors hover:bg-accent",
                  selected?.id === s.id && "before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-foreground",
                )}
              >
                <span className="min-w-0">
                  <span className="block font-medium">
                    {s.kind === 2 ? "Bull call" : "Bear put"} <span className="num">{fmtStrike(s.kind === 2 ? s.strike : s.strike2)} → {fmtStrike(s.kind === 2 ? s.strike2 : s.strike)}</span>
                  </span>
                  <span className="label">Δ {s.delta.toFixed(2)}</span>
                </span>
                <span className="num shrink-0 text-right">
                  <span className="block">{px(s.fair)}</span>
                  <span className="text-xs text-up">max +{px(s.strike2 - s.strike - s.fair)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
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
  const row = (l: Level, up: boolean) => (
    <div key={String(l.price)} className="relative grid grid-cols-3 px-4 py-1 text-sm">
      <span
        className={cn("absolute inset-y-0.5 right-0 opacity-20", up ? "bg-up" : "bg-down")}
        style={{ width: `${(Number(l.size) / max) * 100}%` }}
      />
      <span className={cn("num relative font-medium", up ? "text-up" : "text-down")}>{px(Number(l.price) / 1e7)}</span>
      <span className="num relative text-right">{fromUnits(BigInt(l.size), 2)}</span>
      <span className="num relative text-right text-muted-foreground">{l.orders}</span>
    </div>
  );
  return (
    <Panel title="Order book" meta={series.name}>
      {!isVanilla(series) ? (
        <Empty>Spreads trade over RFQ.</Empty>
      ) : (
        <div className="py-2">
          <div className="label grid grid-cols-3 px-4 pb-1">
            <span>Price</span>
            <span className="text-right">Size</span>
            <span className="text-right">Orders</span>
          </div>
          {[...book.asks].reverse().map((l) => row(l, false))}
          <div className="label my-1 border-y border-rule px-4 py-1.5">
            fair {px(series.fair)} · IV {pct(series.iv, 0)}
          </div>
          {book.bids.map((l) => row(l, true))}
          {book.bids.length + book.asks.length === 0 && <Empty className="py-4">Empty book.</Empty>}
        </div>
      )}
    </Panel>
  );
}

// ---- ticket -----------------------------------------------------------------------

function Ticket({ series, spot, side, onSide }: { series: SeriesView; spot: number; side: "buy" | "sell"; onSide: (s: "buy" | "sell") => void }) {
  const { wallet, client, act, snapshot } = useStore();
  const { positions } = useAccount();
  const vanilla = isVanilla(series);
  const auction: AuctionView | undefined = snapshot?.auctions?.find((a) => a.seriesId === series.id);
  const auctionOpen = auction?.guard === "open";
  // The book only helps when someone rests on the other side; otherwise ask the maker over RFQ.
  const bookFor = (sd: "buy" | "sell") => vanilla && (sd === "buy" ? series.ask : series.bid) > 0;
  // Buying: the vault auction when it is no dearer than the book's ask (same
  // taker fee) and near the vault's own value of the option; an auction still
  // high on its way down is never the default.
  const defaultVenue = (sd: "buy" | "sell"): Venue => {
    const vaultUsd = auction && auctionOpen ? usdOf(auction, Number(auction.price) / 1e7, spot) : Infinity;
    const near = auction ? (valueMultiple(auction, BigInt(auction.price)) ?? Infinity) <= GOOD_MULTIPLE : false;
    if (sd === "buy" && auctionOpen && near && (!bookFor("buy") || vaultUsd < series.ask)) return "vault";
    return bookFor(sd) ? "book" : "rfq";
  };
  const [venue, setVenue] = useState<Venue>(defaultVenue(side));
  const [size, setSize] = useState("1");
  const [price, setPrice] = useState(() => (side === "buy" ? series.ask || series.fair : series.bid || series.fair).toFixed(4));
  const [quote, setQuote] = useState<QuoteResponse>();
  const [busy, setBusy] = useState(false);
  const now = useNow(quote ? 500 : 15_000);

  useEffect(() => {
    setPrice((side === "buy" ? series.ask || series.fair : series.bid || series.fair).toFixed(4));
    setQuote(undefined);
    setVenue(defaultVenue(side));
  }, [side, series.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const vault = useAuctionBuy(venue === "vault" ? auction : undefined, size);

  const held = Number(positions.find((p) => p.series_id === series.id)?.long ?? 0n) / 1e7;
  // Selling something you hold: default to closing out exactly what you have.
  useEffect(() => {
    if (side === "sell" && held > 0) setSize(String(held));
  }, [side, held, series.id]);
  const qty = Number(size) || 0;
  const vaultPx = auction ? usdOf(auction, Number(vault.price) / 1e7, spot) : 0;
  const vaultMultiple = auction ? valueMultiple(auction, vault.price) : undefined;
  const px0 = venue === "vault" ? vaultPx : venue === "rfq" && quote ? Math.abs(Number(quote.quote.premium) / 1e7) / qty : Number(price) || 0;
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
  const mid = series.strike2 ? (series.strike + series.strike2) / 2 : series.strike;
  const lo = Math.max(0, mid - span);
  const hi = mid + span;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const submitBook = () =>
    run(async () => {
      const p = Math.round(Number(price) / TICK) * TICK;
      const priceU = toUnits(p.toFixed(4));
      const sizeU = toUnits(size);
      if (long) await act("Buy order", () => client.placeOrder(series.id, Side.Buy, priceU, sizeU, TimeInForce.Gtc), () => "Order placed");
      else if (!writes) await act("Sell order", () => client.placeOrder(series.id, Side.Sell, priceU, sizeU, TimeInForce.Gtc), () => "Order placed");
      else await act("Sell to open", () => client.sellToOpen(series.id, priceU, sizeU, TimeInForce.Gtc), () => "Options written and listed");
    });

  const requestQuote = () =>
    run(async () => {
      if (!wallet) return;
      const q = await act(
        "Request quote",
        () => relay.quote({ taker: wallet.address, legs: [{ seriesId: series.id, amount: toUnits(size).toString(), side }] }),
        (r) => `Quote: ${fromUnits(BigInt(r.quote.premium), 4)} USDC, firm for 45s`,
      );
      if (q) setQuote(q);
    });

  const fill = () =>
    run(async () => {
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
    });

  const quoteLeft = quote ? quote.quote.valid_until - now : 0;
  const action = long ? "bg-up text-black hover:bg-up/90" : "bg-down text-black hover:bg-down/90";
  const disabled = !wallet || qty <= 0 || busy;
  const absPremium = quote ? (BigInt(quote.quote.premium) < 0n ? -BigInt(quote.quote.premium) : BigInt(quote.quote.premium)) : 0n;

  return (
    <>
      <Panel
        title={
          <span className="flex items-baseline gap-2">
            <span className="num">{series.name}</span>
            <span className="text-xs font-normal text-muted-foreground">{kindLabel(series)}</span>
          </span>
        }
        meta={`${countdown(series.expiry, now)} left`}
        bodyClassName="space-y-4 p-4"
      >
        <div className="grid grid-cols-2 gap-2">
          {(["buy", "sell"] as const).map((k) => (
            <button
              key={k}
              onClick={() => onSide(k)}
              aria-pressed={side === k}
              className={cn(
                "h-10 rounded-md border text-sm font-medium transition-colors",
                side === k
                  ? k === "buy"
                    ? "border-up bg-up text-black"
                    : "border-down bg-down text-black"
                  : "text-muted-foreground hover:border-input hover:text-foreground",
              )}
            >
              {k === "buy" ? "Buy" : "Sell"}
            </button>
          ))}
        </div>
        <Segmented
          variant="line"
          value={venue}
          onChange={setVenue}
          options={[
            { value: "book", label: "Order book", disabled: !vanilla, title: vanilla ? undefined : "Spreads trade over RFQ" },
            { value: "rfq", label: "RFQ" },
            ...(auction
              ? [
                  {
                    value: "vault" as const,
                    label: "Vault auction",
                    disabled: side !== "buy" || !auctionOpen,
                    title: side !== "buy" ? "Vaults only sell" : auctionOpen ? `${auction.vaultName}, paid in ${auction.asset}` : guardShort[auction.guard],
                  },
                ]
              : []),
          ]}
        />
        <div className="grid grid-cols-2 gap-3">
          <Field
            label="Size"
            hint={venue === "vault" && auction ? `max ${fromUnits(BigInt(auction.remaining), 2)}` : `${series.underlying} options`}
            className={venue !== "book" ? "col-span-2" : ""}
          >
            <Input className="num" inputMode="decimal" value={size} onChange={(e) => (setSize(e.target.value), setQuote(undefined))} />
          </Field>
          {venue === "book" && (
            <Field label="Limit price" hint="USDC">
              <Input className="num" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
            </Field>
          )}
        </div>
        {venue === "book" && (
          <div className="-mt-1 grid grid-cols-3 gap-1.5 text-[11px]">
            {(
              [
                ["bid", series.bid, "text-up"],
                ["fair", series.fair, "text-foreground"],
                ["ask", series.ask, "text-down"],
              ] as const
            ).map(([k, v, tone]) => (
              <button
                key={k}
                disabled={!v}
                onClick={() => v && setPrice(v.toFixed(4))}
                className="num rounded-[3px] border border-rule px-2 py-1 text-left transition-colors hover:border-input disabled:opacity-40"
              >
                <span className="text-muted-foreground">{k} </span>
                <span className={tone}>{px(v)}</span>
              </button>
            ))}
          </div>
        )}

        {venue === "vault" && auction ? (
          <div>
            <KV label="Price per option">
              <span className="num">
                {fromUnits(vault.price, 6)} {auction.asset}
                {auction.asset !== "USDC" && <span className="text-muted-foreground"> ≈ {px(vaultPx)}</span>}
                {vaultMultiple !== undefined && <span className="text-muted-foreground"> · {fmtMultiple(vaultMultiple)}</span>}
              </span>
            </KV>
            <KV label="Option value">
              <span className="num">
                {fromUnits(BigInt(auction.value), 6)} {auction.asset}
                <span className="text-muted-foreground"> · {fmtVol(auction)} on-chain</span>
              </span>
            </KV>
            <KV label="Cost">{vault.cost ? `${fromUnits(vault.cost, 4)} ${auction.asset}` : "—"}</KV>
            <KV label="Taker fee (0.30%)">{vault.cost ? fromUnits(vault.fee, 4) : "—"}</KV>
            <KV label="Break-even">{px0 ? px(breakeven) : "—"}</KV>
            <KV label="You pay" strong>
              {vault.cost ? (
                <>
                  {fromUnits(vault.total, 4)} {auction.asset}
                  {auction.asset !== "USDC" && <span className="font-normal text-muted-foreground"> ≈ {nf(usdOf(auction, Number(vault.total) / 1e7, spot), 2)} USDC</span>}
                </>
              ) : (
                "—"
              )}
            </KV>
          </div>
        ) : (
        <div>
          <KV label="Premium">{premium ? `${nf(premium, 4)} USDC` : "—"}</KV>
          <KV label="Taker fee (0.30%)">{premium ? nf(fee, 4) : "—"}</KV>
          {!long && <KV label={writes ? "Collateral to lock" : "From your longs"}>{writes ? collateral : `${nf(qty, 4)} held`}</KV>}
          <KV label="Break-even">{px0 ? px(breakeven) : "—"}</KV>
          <KV label={long ? "Max loss" : "Max gain"} strong>
            {premium ? `${nf(premium + (long ? fee : -fee), 4)} USDC` : "—"}
          </KV>
        </div>
        )}

        {!wallet ? (
          <Button className="w-full" size="lg" disabled>
            Connect a wallet to trade
          </Button>
        ) : venue === "vault" ? (
          <Button className={cn("w-full", action)} size="lg" disabled={disabled || vault.busy || !!vault.problem} onClick={vault.buy}>
            Buy from {auction?.vaultName ?? "vault"}
          </Button>
        ) : venue === "book" ? (
          <Button className={cn("w-full", action)} size="lg" disabled={disabled} onClick={submitBook}>
            {long ? "Place buy order" : writes ? "Write & sell" : "Place sell order"}
          </Button>
        ) : quote && quoteLeft > 0 ? (
          <div className="space-y-2">
            <Button className={cn("w-full", action)} size="lg" disabled={busy} onClick={fill}>
              Accept {fromUnits(absPremium, 4)} USDC ({Math.ceil(quoteLeft)}s)
            </Button>
            <Button variant="ghost" className="w-full" onClick={() => setQuote(undefined)}>
              Cancel quote
            </Button>
          </div>
        ) : (
          <Button className="w-full" size="lg" variant="outline" disabled={disabled} onClick={requestQuote}>
            {quote ? "Quote expired, request again" : "Request quote"}
          </Button>
        )}
        <Hint className={venue === "vault" && vault.problem && qty > 0 ? "text-down" : undefined}>
          {venue === "vault"
            ? (qty > 0 && vault.problem) ||
              `The vault values this option on-chain from the oracle and the volatility it measures there, then auctions it from above that value to below it. It writes them against its own ${auction?.asset}; you pay exactly the price shown, in ${auction?.asset}, fixed when you sign.`
            : venue === "book"
            ? long
              ? "Escrows USDC at your limit. Whatever matches fills now; the rest rests as an order you can cancel from Portfolio. Resting orders must be worth at least 0.1 USDC."
              : writes
                ? "You don't hold this option, so selling writes it first: collateral stays locked until expiry, or until you buy back and close."
                : "Escrows your longs at your limit. Whatever matches fills now; the rest rests as an order you can cancel from Portfolio."
            : "The market maker signs a firm quote for exactly this trade; you co-sign and submit. It settles atomically, or not at all."}
        </Hint>
      </Panel>

      <Panel title="P&L at expiry" meta={`${long ? "long" : "short"} ${nf(qty, 2)} · USDC`} bodyClassName="p-4">
        <PayoffChart
          pnl={(s) => pnlAtExpiry(series, s, px0 || series.fair, long) * qty}
          lo={lo}
          hi={hi}
          spot={spot}
          marks={series.strike2 ? [{ at: series.strike, label: "K1" }, { at: series.strike2, label: "K2" }] : [{ at: series.strike, label: "K" }]}
          height={210}
          format={(n) => px(n)}
          formatPnl={(n) => `${n >= 0 ? "+" : "−"}${Math.abs(n).toFixed(4)}`}
        />
        <div className="mt-3 grid grid-cols-4 gap-2 border-t pt-3">
          {[
            ["Δ", series.delta.toFixed(2)],
            ["Γ", series.gamma.toPrecision(2)],
            ["Vega", series.vega.toPrecision(2)],
            ["Θ/day", series.theta.toPrecision(2)],
          ].map(([k, v]) => (
            <div key={k}>
              <div className="label">{k}</div>
              <div className="num mt-0.5 truncate text-[13px]">{v}</div>
            </div>
          ))}
        </div>
      </Panel>
    </>
  );
}
