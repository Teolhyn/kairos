import { Side, fromUnits, type Position } from "@kairos/sdk";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Empty, PageHeader, Panel, Signed } from "@/components/kit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { expiryLabel, nf, px } from "@/lib/format";
import { pnlAtExpiry, useAccount, useNow } from "@/lib/hooks";
import { relay, type EntryView, type SeriesView } from "@/lib/relay";
import { useStore } from "@/lib/store";

const TAKER = 0.003;
const SETTLE = 0.001;
/** The demo maker's RFQ quotes sit this far either side of fair value. */
const RFQ_HALF_SPREAD = 0.02;

/**
 * What closing the position right now would return (USDC; negative = it costs
 * you): the best book price, or failing that an estimate of the maker's RFQ quote.
 */
function sellNow(s: SeriesView, net: number, settled: boolean, mark: number): { value: number; rfq: boolean } | undefined {
  if (settled) return { value: mark * net * (net > 0 ? 1 - SETTLE : 1), rfq: false };
  if (net > 0) {
    if (s.bid) return { value: s.bid * net * (1 - TAKER), rfq: false };
    return s.fair > 0 ? { value: s.fair * (1 - RFQ_HALF_SPREAD) * net * (1 - TAKER), rfq: true } : undefined;
  }
  if (net < 0) {
    if (s.ask) return { value: s.ask * net * (1 + TAKER), rfq: false };
    return s.fair > 0 ? { value: s.fair * (1 + RFQ_HALF_SPREAD) * net * (1 + TAKER), rfq: true } : undefined;
  }
  return { value: 0, rfq: false };
}

/** "Sell now" cell text: book prices plain, RFQ estimates marked. */
const exitText = (r: { exit?: { value: number; rfq: boolean } }) =>
  r.exit === undefined ? "—" : `${r.exit.rfq ? "≈" : ""}${nf(r.exit.value, 2)}${r.exit.rfq ? " RFQ" : ""}`;

/** Units for an on-chain amount in `asset`: USDC to the cent, underlyings finer. */
const amount = (x: number, asset: string) => `${nf(x, asset === "USDC" || x >= 100 ? 2 : x >= 0.01 ? 4 : 6)} ${asset}`;

/**
 * What settlement moves, in the series' collateral asset: calls pay out in
 * the underlying (USD payoff / settlement price), puts and spreads in USDC.
 */
function settlementFlows(s: SeriesView, long: number, short: number, collateral: number) {
  if (s.settlement === undefined) return undefined;
  const usd = pnlAtExpiry(s, s.settlement, 0, true);
  const asset = s.kind === 0 ? s.underlying : "USDC";
  const per = s.kind === 0 ? usd / s.settlement : usd;
  return {
    asset,
    /** Paid to the holder on redeem, after the settlement fee. */
    payout: long * per * (1 - SETTLE),
    /** Collateral returned when the short settles. */
    unlock: Math.max(collateral - short * per, 0),
  };
}

/** Everything the UI shows about one position, computed once. */
function view(p: Position, s: SeriesView, entry: EntryView | undefined, now: number) {
  const long = Number(p.long) / 1e7;
  const short = Number(p.short) / 1e7;
  const expired = s.expiry <= now;
  const settled = s.settlement !== undefined;
  const mark = settled ? pnlAtExpiry(s, s.settlement!, 0, true) : s.fair;
  const net = long - short;
  const flows = settlementFlows(s, long, short, Number(p.collateral) / 1e7);
  // A settled long-only position that pays nothing: redeeming it only tidies the list.
  const worthless = !!flows && long > 0 && short === 0 && flows.payout <= 0;
  // Only trust the entry when recorded fills explain the whole on-chain position.
  const known = !!entry && net !== 0 && Math.abs(entry.net - net) < 1e-6;
  return {
    p,
    s,
    long,
    short,
    expired,
    settled,
    flows,
    worthless,
    mark,
    net,
    value: net * mark,
    exit: sellNow(s, net, settled, mark),
    entry: known ? entry : undefined,
    pnl: known ? (mark - entry!.avgEntry) * net + entry!.realized : undefined,
    collateral: BigInt(p.collateral) > 0n ? fromUnits(BigInt(p.collateral), 4) : undefined,
    status: worthless ? `expired worthless @ ${px(s.settlement!)}` : settled ? `settled @ ${px(s.settlement!)}` : expired ? "awaiting settlement" : expiryLabel(s.expiry),
  };
}
type Row = ReturnType<typeof view>;

function Actions({ r }: { r: Row }) {
  const { client, act } = useStore();
  const { s, p, long, short, expired, settled, flows } = r;
  const closable = !expired && long > 0 && short > 0;
  const btn = "h-7 px-2.5 text-xs";
  return (
    <div className="flex flex-wrap justify-end gap-1.5">
      {closable && (
        <Button
          variant="outline"
          className={btn}
          title="Burn matching longs and shorts and unlock collateral"
          onClick={() => act("Close", () => client.close(s.id, BigInt(p.long) < BigInt(p.short) ? BigInt(p.long) : BigInt(p.short)))}
        >
          Close {nf(Math.min(long, short), 2)}
        </Button>
      )}
      {!expired && long > short && (
        <Button asChild variant="outline" className={btn}>
          <Link to={`/app/trade?series=${s.id}&side=sell`}>Sell</Link>
        </Button>
      )}
      {!expired && short > long && (
        <Button asChild variant="outline" className={btn}>
          <Link to={`/app/trade?series=${s.id}&side=buy`}>Buy back</Link>
        </Button>
      )}
      {expired && !settled && (
        <Button variant="outline" className={btn} onClick={() => act("Settle series", () => client.settleSeries(s.id))}>
          Settle
        </Button>
      )}
      {flows && long > 0 && flows.payout > 0 && (
        <Button className={btn} onClick={() => act("Redeem", () => client.redeem(s.id))}>
          Redeem {amount(flows.payout, flows.asset)}
        </Button>
      )}
      {flows && long > 0 && flows.payout <= 0 && short > 0 && (
        <span className="self-center text-xs text-muted-foreground">longs expired worthless</span>
      )}
      {flows && short > 0 && (
        <Button className={btn} onClick={() => act("Settle short", () => client.settleShort(s.id))}>
          {flows.unlock > 0 ? `Unlock ${amount(flows.unlock, flows.asset)}` : "Settle short"}
        </Button>
      )}
    </div>
  );
}

function Pnl({ r }: { r: Row }) {
  if (r.pnl === undefined) return <span className="text-muted-foreground">—</span>;
  return (
    <Signed value={r.pnl}>
      {r.pnl >= 0 ? "+" : ""}
      {nf(r.pnl, 2)}
    </Signed>
  );
}

function Head({ children, tip }: { children: React.ReactNode; tip?: string }) {
  const cls = "h-9 px-3 text-right text-xs font-normal text-muted-foreground";
  if (!tip) return <TableHead className={cls}>{children}</TableHead>;
  return (
    <TableHead className={cls}>
      <Tooltip>
        <TooltipTrigger className="cursor-help underline decoration-dotted underline-offset-4">{children}</TooltipTrigger>
        <TooltipContent className="max-w-60">{tip}</TooltipContent>
      </Tooltip>
    </TableHead>
  );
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

  const header = (
    <PageHeader title="Portfolio">
      A filled trade is a position and can't be cancelled. To exit before expiry, <b className="text-foreground">sell</b> your options (or{" "}
      <b className="text-foreground">buy back</b> ones you wrote, then <b className="text-foreground">close</b>). After expiry the series
      settles at the oracle price: redeem longs that finished in the money, and unlock what's left of the collateral on shorts.
    </PageHeader>
  );

  if (!wallet) {
    return (
      <>
        {header}
        <Panel>
          <Empty>Connect a wallet to see your positions.</Empty>
        </Panel>
      </>
    );
  }

  const all: Row[] = positions
    .map((p) => ({ p, s: byId.get(p.series_id) }))
    .filter((r): r is { p: Position; s: SeriesView } => !!r.s && (BigInt(r.p.long) > 0n || BigInt(r.p.short) > 0n))
    .sort((a, b) => a.s.expiry - b.s.expiry)
    .map(({ p, s }) => view(p, s, entries[s.id], now));
  const rows = all.filter((r) => !r.worthless);
  const worthless = all.filter((r) => r.worthless);
  const clear = (ids: number[]) =>
    act(ids.length > 1 ? `Clear ${ids.length} positions` : "Clear position", async () => {
      for (const id of ids) await client.redeem(id);
    });

  const totalValue = rows.reduce((a, r) => a + r.value, 0);
  const totalPnl = all.reduce((a, r) => a + (r.pnl ?? 0), 0);
  const td = "px-3 py-2 text-right num";

  return (
    <>
      {header}
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-3">
          {[
            ["Positions", String(rows.length)],
            ["Est. value", `${nf(totalValue, 2)}`],
            ["Open orders", String(orders.length)],
          ].map(([k, v]) => (
            <div key={k} className="rounded-md border p-3 sm:p-4">
              <div className="label mb-1">{k}</div>
              <div className="num text-lg font-semibold sm:text-xl">{v}</div>
            </div>
          ))}
        </div>

        <Panel
          title="Positions"
          meta={
            <span>
              P&amp;L in USDC{" "}
              <Signed value={totalPnl}>
                {totalPnl >= 0 ? "+" : ""}
                {nf(totalPnl, 2)}
              </Signed>
            </span>
          }
        >
          {rows.length === 0 ? (
            <Empty>
              {worthless.length ? "No open positions." : "No positions yet."} <Link to="/app/trade" className="text-foreground underline underline-offset-4">Find a trade</Link>
            </Empty>
          ) : (
            <>
              <Table className="hidden lg:table">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="h-9 px-3 text-xs font-normal text-muted-foreground">Series</TableHead>
                    <Head>Long</Head>
                    <Head>Short</Head>
                    <Head>Collateral</Head>
                    <Head tip="Average price you paid (or received, for shorts) per option, from your recorded fills. Fees excluded.">Avg entry</Head>
                    <Head tip="Model fair value per option now; after settlement, the actual payout.">Mark</Head>
                    <Head tip="Net options × mark.">Value</Head>
                    <Head tip="What exiting right now would return after the 0.30% taker fee: the best order-book bid (or, for shorts, the cost of buying back at the ask). When the book is empty, an estimate of the market maker's RFQ quote (fair value ± 2%), marked ≈ RFQ.">Sell now</Head>
                    <Head tip="(Mark − avg entry) × net, plus anything already realized.">P&amp;L</Head>
                    <Head>Status</Head>
                    <Head> </Head>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r) => (
                    <TableRow key={r.s.id}>
                      <TableCell className="px-3 py-2 font-medium">{r.s.name}</TableCell>
                      <TableCell className={td}>{r.long ? nf(r.long, 4) : "—"}</TableCell>
                      <TableCell className={td}>{r.short ? nf(r.short, 4) : "—"}</TableCell>
                      <TableCell className={td}>{r.collateral ?? "—"}</TableCell>
                      <TableCell className={td}>{r.entry ? `${r.entry.approx ? "≈" : ""}${px(r.entry.avgEntry)}` : "—"}</TableCell>
                      <TableCell className={td}>{px(r.mark)}</TableCell>
                      <TableCell className={td}>{nf(r.value, 2)}</TableCell>
                      <TableCell className={`${td} text-muted-foreground`}>
                        {exitText(r)}
                      </TableCell>
                      <TableCell className={td}>
                        <Pnl r={r} />
                      </TableCell>
                      <TableCell className="px-3 py-2 text-right text-xs text-muted-foreground">{r.status}</TableCell>
                      <TableCell className="px-3 py-2">
                        <Actions r={r} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              {/* Below lg: one card per position */}
              <ul className="divide-y lg:hidden">
                {rows.map((r) => (
                  <li key={r.s.id} className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="truncate font-semibold">{r.s.name}</div>
                        <div className="text-xs text-muted-foreground">{r.status}</div>
                      </div>
                      <div className="flex shrink-0 gap-1">
                        {r.long > 0 && <Badge className="bg-up/15 text-up">long {nf(r.long, 2)}</Badge>}
                        {r.short > 0 && <Badge className="bg-down/15 text-down">short {nf(r.short, 2)}</Badge>}
                      </div>
                    </div>
                    <dl className="grid grid-cols-3 gap-x-3 gap-y-2 text-sm">
                      {(
                        [
                          ["Entry", r.entry ? `${r.entry.approx ? "≈" : ""}${px(r.entry.avgEntry)}` : "—"],
                          ["Mark", px(r.mark)],
                          ["Value", nf(r.value, 2)],
                          ["Sell now", exitText(r)],
                          ["Collateral", r.collateral ?? "—"],
                        ] as const
                      ).map(([k, v]) => (
                        <div key={k}>
                          <dt className="text-[11px] text-muted-foreground">{k}</dt>
                          <dd className="num">{v}</dd>
                        </div>
                      ))}
                      <div>
                        <dt className="text-[11px] text-muted-foreground">P&amp;L</dt>
                        <dd>
                          <Pnl r={r} />
                        </dd>
                      </div>
                    </dl>
                    <Actions r={r} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </Panel>

        {worthless.length > 0 && (
          <Panel
            title="Expired worthless"
            meta={
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                title="Removes them from this list. Pays nothing; each costs a small network fee."
                onClick={() => clear(worthless.map((r) => r.s.id))}
              >
                Clear all
              </Button>
            }
          >
            <p className="border-b px-4 py-2.5 text-xs text-muted-foreground">
              These settled out of the money and pay nothing. There's no need to redeem them: clearing only removes them from your list.
            </p>
            <ul className="divide-y">
              {worthless.map((r) => (
                <li key={r.s.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-muted-foreground">{r.s.name}</div>
                    <div className="num text-xs text-faint">
                      long {nf(r.long, 4)}, settled @ {px(r.s.settlement!)}
                    </div>
                  </div>
                  <div className="num text-right text-sm">
                    <Pnl r={r} />
                  </div>
                  <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => clear([r.s.id])}>
                    Clear
                  </Button>
                </li>
              ))}
            </ul>
          </Panel>
        )}

        <Panel title="Open orders" meta={String(orders.length)}>
          {orders.length === 0 ? (
            <Empty>No resting orders.</Empty>
          ) : (
            <ul className="divide-y">
              {orders.map((o) => {
                const s = byId.get(o.series_id);
                const buy = o.side === Side.Buy;
                return (
                  <li key={String(o.id)} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <Badge className={buy ? "bg-up/15 text-up" : "bg-down/15 text-down"}>{buy ? "Buy" : "Sell"}</Badge>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{s?.name ?? `#${o.series_id}`}</div>
                      <div className="num text-xs text-muted-foreground">
                        {fromUnits(BigInt(o.size), 4)} @ {px(Number(o.price) / 1e7)}, escrowing{" "}
                        {buy ? `${fromUnits(BigInt(o.escrow), 2)} USDC` : `${fromUnits(BigInt(o.size), 4)} longs`}
                      </div>
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => act("Cancel order", () => client.cancelOrder(BigInt(o.id)))}>
                      Cancel
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
