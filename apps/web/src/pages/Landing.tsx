import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { PayoffChart } from "@/components/PayoffChart";
import { SiteHeader } from "@/components/SiteHeader";
import { Logo } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { deployment, explorer } from "@/lib/deployment";
import { nf, px, short } from "@/lib/format";
import { relay, type Snapshot, type VaultRow } from "@/lib/relay";
import { cn } from "@/lib/utils";

/** Normalized products for the hero chart (spot = 100). */
const PRODUCTS = [
  {
    key: "call",
    name: "Long call",
    line: "Pay a premium for the upside above the strike. Your loss is capped at the premium.",
    pnl: (s: number) => Math.max(s - 100, 0) - 4,
    marks: [{ at: 100, label: "K" }],
  },
  {
    key: "put",
    name: "Long put",
    line: "Insurance: you are paid as the price falls below the strike.",
    pnl: (s: number) => Math.max(100 - s, 0) - 4,
    marks: [{ at: 100, label: "K" }],
  },
  {
    key: "bull",
    name: "Bull call spread",
    line: "A directional view with defined risk. Both the most you can lose and the most you can make are known before you trade.",
    pnl: (s: number) => Math.min(Math.max(s - 100, 0), 15) - 5,
    marks: [
      { at: 100, label: "K1" },
      { at: 115, label: "K2" },
    ],
  },
  {
    key: "bear",
    name: "Bear put spread",
    line: "Profits from a decline down to the lower strike, settled in USDC.",
    pnl: (s: number) => Math.min(Math.max(100 - s, 0), 15) - 5,
    marks: [
      { at: 85, label: "K1" },
      { at: 100, label: "K2" },
    ],
  },
  {
    key: "cc",
    name: "Covered call (vault)",
    line: "What a vault holds: the asset plus a short call. You earn premium and give up the rally beyond the strike.",
    pnl: (s: number) => s - 100 - Math.max(s - 110, 0) + 2,
    marks: [{ at: 110, label: "K" }],
  },
];

const VENUES = [
  {
    title: "Order book",
    body:
      "A fully on-chain central limit order book for every series, with price-time priority. Buy orders escrow USDC and sell orders escrow options. Sell-to-open writes the options and lists them in one signature.",
    spec: [
      ["Matching", "price-time, ≤16 fills/tx"],
      ["Orders", "GTC, IOC, post-only"],
      ["Fees", "maker 0, taker 0.30%"],
    ],
  },
  {
    title: "Request for quote",
    body:
      "For size and multi-leg trades. A market maker signs a Soroban authorization for one exact quote, and you co-sign the same transaction. Both sides settle atomically, with no deposits and no counterparty to chase.",
    spec: [
      ["Legs", "1–4, atomic"],
      ["Quote life", "45 s, single use"],
      ["Premium", "USDC or in kind"],
    ],
  },
  {
    title: "Option vaults",
    body:
      "Deposit once. Each round the vault values an out-of-the-money option on-chain and sells it in an open auction, written against your deposit as buyers take it. The premium is your yield, and on-chain guards bound every round.",
    spec: [
      ["Strategies", "covered call, cash-secured put"],
      ["Guards", "≥3% OTM, expiry window, min premium"],
      ["Fee", "10% of premium"],
    ],
  },
  {
    title: "Directional",
    body:
      "Choose up or down, a target and a date. Kairos turns that view into a call or put spread: one position, settled in USDC, that cannot be liquidated and whose best and worst outcomes you see before trading.",
    spec: [
      ["Instruments", "call & put spreads"],
      ["Max loss", "premium paid"],
      ["Settles", "USDC at expiry"],
    ],
  },
];

function useLive() {
  const [snap, setSnap] = useState<Snapshot>();
  const [vaults, setVaults] = useState<VaultRow[]>();
  useEffect(() => {
    relay.markets().then(setSnap).catch(() => undefined);
    relay.vaults().then(setVaults).catch(() => undefined);
  }, []);
  return { snap, vaults };
}

/** A product's payoff as a small glyph, drawn from the same function as the big chart. */
/** A product's payoff as a small glyph, drawn from the same function as the big chart. */
function Glyph({ pnl, className }: { pnl: (s: number) => number; className?: string }) {
  const pts = Array.from({ length: 25 }, (_, i) => {
    const s = 70 + (60 * i) / 24;
    return `${(i * 28) / 24},${(10 - pnl(s) * (8 / 25)).toFixed(2)}`;
  });
  return (
    <svg viewBox="-1 0 30 20" className={cn("h-4 w-6 shrink-0 overflow-visible", className)} aria-hidden>
      <polyline points={pts.join(" ")} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

/** Worst case, best case and break-even of a normalized product (spot 100). */
function profile(pnl: (s: number) => number) {
  const xs = Array.from({ length: 3001 }, (_, i) => i / 10);
  const ys = xs.map(pnl);
  const min = Math.min(...ys);
  const unlimited = pnl(300) > pnl(250) + 1e-6;
  const max = Math.max(...ys);
  const be: number[] = [];
  for (let i = 1; i < xs.length; i++) {
    if ((ys[i - 1] < 0 && ys[i] >= 0) || (ys[i - 1] >= 0 && ys[i] < 0)) be.push(xs[i]);
  }
  return { loss: -min, gain: unlimited ? undefined : max, be };
}

function SectionHead({ index, title, children }: { index: string; title: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid gap-6 border-t pt-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:gap-16">
      <div className="flex gap-6 sm:gap-10">
        <span className="label pt-2">{index}</span>
        <h2 className="display text-4xl text-balance sm:text-6xl">{title}</h2>
      </div>
      <p className="max-w-[56ch] text-[15px] leading-relaxed text-muted-foreground lg:pt-2">{children}</p>
    </div>
  );
}

const STEPS = [
  ["Deposit", "You deposit 10,000 XLM. Between rounds, shares are minted at once; during a round, the deposit waits for the next one."],
  ["Auction", "The vault prices a call 8% above spot from the oracle and auctions it from above that value down; anyone can buy any part."],
  ["Settle", "At expiry the oracle fixes the price. Below the strike the vault keeps everything; above it, it pays only the difference."],
  ["Repeat", "Stay for the next round, or leave: queued withdrawals are paid at the closing share price."],
];

const FEES = [
  ["Taker", "0.30", "1.00", "Premium of every order book, RFQ or vault auction fill"],
  ["Maker", "0", "0", "Resting orders are free"],
  ["Settlement", "0.10", "0.50", "In-the-money payout at redemption"],
  ["Vault performance", "10", "30", "Premium a vault earns each round"],
];

const SCENARIOS = [
  { at: "$0.1100", move: "−8%", ends: "10,089.73 XLM", vs: 9.87 },
  { at: "$0.1300", move: "+8%", ends: "10,089.73 XLM", vs: 11.66 },
  { at: "$0.1600", move: "+33%", ends: "8,214.73 XLM", vs: -285.64 },
];

export function Landing() {
  const [active, setActive] = useState(2);
  const { snap, vaults } = useLive();
  const product = PRODUCTS[active];
  const prof = useMemo(() => profile(product.pnl), [product]);

  const stats = useMemo(() => {
    const now = Date.now() / 1000;
    const live = snap?.series.filter((s) => s.expiry > now) ?? [];
    const oiUsd = live.reduce((a, s) => a + s.openInterest * (s.kind === 0 || s.kind === 1 ? s.strike : s.strike2 - s.strike), 0);
    const tvl =
      vaults?.reduce((a, v) => {
        const assets = Number(v.info.total_assets) / 1e7;
        const usd = v.asset === "USDC" ? 1 : snap?.spots[v.asset] ?? 0;
        return a + assets * usd;
      }, 0) ?? 0;
    return { series: live.length, oiUsd, tvl, trades: (snap?.stats.bookTrades ?? 0) + (snap?.stats.rfqFills ?? 0) };
  }, [snap, vaults]);

  const ticker: [string, string][] = [
    ...deployment.underlyings.map((u): [string, string] => [`${u}/USDC`, snap ? px(snap.spots[u]) : "–"]),
    ["Live series", snap ? String(stats.series) : "–"],
    ["Open interest", snap ? `$${nf(stats.oiUsd, 0)}` : "–"],
    ["Vault deposits", vaults ? `$${nf(stats.tvl, 0)}` : "–"],
    ["Fills", snap ? String(stats.trades) : "–"],
  ];

  const contracts = [
    ["options-core", deployment.contracts.core, "Series, collateral, settlement and fees"],
    ["orderbook", deployment.contracts.orderbook, "Central limit order book"],
    ["rfq", deployment.contracts.rfq, "Signed quotes, filled atomically"],
    ...deployment.vaults.map((v) => [v.name.toLowerCase().replace(/ /g, "-"), v.id, "Option vault"]),
    ["oracle", deployment.oracle.address, deployment.oracle.kind === "reflector" ? "Reflector price feed, SEP-40" : "Mock price feed, SEP-40"],
  ];

  return (
    <div className="min-h-dvh">
      <SiteHeader />

      {/* Hero */}
      <section className="mx-auto max-w-[1240px] px-4 pt-14 sm:px-6 sm:pt-24">
        <h1 className="display text-[clamp(3.4rem,10.5vw,8.75rem)]">
          Options, settled
          <br />
          <span className="text-faint">on Stellar.</span>
        </h1>
        <div className="mt-8 flex flex-col gap-8 sm:mt-12 md:flex-row md:items-end md:justify-between">
          <p className="max-w-[46ch] text-base leading-relaxed text-muted-foreground sm:text-lg">
            An order book, request-for-quote, option vaults and defined-risk spreads. Every option is fully collateralized
            and paid out at an oracle price, by smart contracts alone.
          </p>
          <div className="flex shrink-0 flex-wrap items-center gap-3">
            <Button asChild size="lg" className="h-11 rounded-md px-6 text-[15px]">
              <Link to="/app/trade">
                Start trading <ArrowRight />
              </Link>
            </Button>
            <Button asChild size="lg" variant="outline" className="h-11 rounded-md px-6 text-[15px]">
              <Link to="/app/vaults">Earn with vaults</Link>
            </Button>
          </div>
        </div>

        {/* The instrument: the chart on a grid, the products beside it. */}
        <figure className="mt-14 grid min-w-0 grid-cols-1 overflow-hidden rounded-md border sm:mt-20 lg:grid-cols-[minmax(0,1fr)_19rem]">
          <div className="min-w-0">
            <figcaption className="flex items-center justify-between gap-4 border-b px-4 py-3 sm:px-5">
              <span className="label">P&amp;L at expiry, spot = 100</span>
              <span className="text-[13px] font-medium">{product.name}</span>
            </figcaption>
            <div className="bg-grid px-4 pt-4 pb-2 sm:px-5">
              <PayoffChart
                pnl={product.pnl}
                lo={70}
                hi={130}
                spot={100}
                marks={product.marks}
                animate
                yRange={[-25, 25]}
                height={340}
                format={(n) => n.toFixed(0)}
              />
            </div>
            <dl className="grid grid-cols-3 border-t">
              {[
                ["Worst case", `−${prof.loss.toFixed(0)}`, "text-down"],
                ["Best case", prof.gain === undefined ? "Unlimited" : `+${prof.gain.toFixed(0)}`, "text-up"],
                ["Break-even", prof.be.map((b) => b.toFixed(0)).join(" / ") || "–", ""],
              ].map(([k, v, tone], i) => (
                <div key={k} className={cn("px-4 py-3 sm:px-5", i > 0 && "border-l")}>
                  <dt className="label">{k}</dt>
                  <dd className={cn("num mt-1 text-lg sm:text-xl", tone)}>{v}</dd>
                </div>
              ))}
            </dl>
          </div>
          <div className="flex flex-col border-t lg:border-t-0 lg:border-l">
            <ol>
              {PRODUCTS.map((p, i) => (
                <li key={p.key} className="border-b">
                  <button
                    onMouseEnter={() => setActive(i)}
                    onFocus={() => setActive(i)}
                    onClick={() => setActive(i)}
                    aria-pressed={i === active}
                    className={cn(
                      "relative flex w-full items-center gap-3 px-4 py-3.5 text-left text-sm transition-colors focus-visible:outline-offset-[-2px] sm:px-5",
                      i === active ? "text-foreground before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <span className="label w-5">{String(i + 1).padStart(2, "0")}</span>
                    <span className="flex-1">{p.name}</span>
                    <Glyph pnl={p.pnl} className={i === active ? "text-up" : "opacity-50"} />
                  </button>
                </li>
              ))}
            </ol>
            <p className="min-h-[6lh] px-4 py-4 text-sm leading-relaxed text-muted-foreground sm:px-5 lg:min-h-0">{product.line}</p>
          </div>
        </figure>
      </section>

      {/* Live data */}
      <div className="mx-auto mt-16 max-w-[1240px] px-4 sm:mt-24 sm:px-6" aria-label="Live venue data">
        <dl className="scrollbar-none flex overflow-x-auto border-y">
          {ticker.map(([k, v]) => (
            <div key={k} className="shrink-0 border-r px-4 py-3 first:pl-0 last:border-r-0 sm:px-6">
              <dt className="label whitespace-nowrap">{k}</dt>
              <dd className="num mt-1 text-[15px] whitespace-nowrap">{v}</dd>
            </div>
          ))}
        </dl>
      </div>

      {/* Venue */}
      <section id="venue" className="mx-auto max-w-[1240px] scroll-mt-20 px-4 py-24 sm:px-6 sm:py-32">
        <SectionHead index="01" title="One clearing house, four ways in.">
          Every route settles through the same core contract. It holds the collateral, mints the long to the buyer and the
          short to the writer, and pays out at the oracle price. Writers lock the most an option can ever pay, so nobody is
          liquidated and losses are never shared out.
        </SectionHead>
        <div className="mt-14 grid border-t sm:grid-cols-2 lg:grid-cols-4">
          {VENUES.map((v, i) => (
            <article
              key={v.title}
              className={cn(
                "flex flex-col border-b py-6 sm:px-6 sm:first:pl-0 lg:border-b-0",
                i % 2 === 1 && "sm:border-l",
                i > 0 && "lg:border-l",
                i === 2 && "sm:pl-0 lg:pl-6",
              )}
            >
              <span className="label">{String(i + 1).padStart(2, "0")}</span>
              <h3 className="mt-8 text-xl font-medium tracking-[-0.02em]">{v.title}</h3>
              <p className="mt-3 flex-1 text-sm leading-relaxed text-muted-foreground">{v.body}</p>
              <dl className="mt-6 grid gap-2 border-t pt-4">
                {v.spec.map(([k, val]) => (
                  <div key={k} className="flex justify-between gap-4 text-[13px]">
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="text-right">{val}</dd>
                  </div>
                ))}
              </dl>
            </article>
          ))}
        </div>
      </section>

      {/* Yield: the one inverted band. */}
      <section id="yield" className="scroll-mt-20 bg-white text-black">
        <div className="mx-auto max-w-[1240px] px-4 py-24 sm:px-6 sm:py-32">
          <div className="grid gap-6 border-t border-black/15 pt-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:gap-16">
            <div className="flex gap-6 sm:gap-10">
              <span className="label pt-2 text-black/50">02</span>
              <h2 className="display text-4xl text-balance sm:text-6xl">Somebody pays for convexity.</h2>
            </div>
            <p className="max-w-[56ch] text-[15px] leading-relaxed text-black/60 lg:pt-2">
              Vault yield is option premium: cash traders pay for crash insurance or leveraged upside. Nothing is emitted,
              borrowed or subsidized. In return a call vault gives up the rally beyond its strike, and a put vault buys the
              dip at its strike.
            </p>
          </div>

          <ol className="mt-14 grid gap-px border-y border-black/15 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map(([h, p], i) => (
              <li key={h} className={cn("py-6 sm:px-6", i % 2 === 0 ? "sm:pl-0" : "sm:border-l sm:border-black/15", i === 2 && "lg:border-l lg:border-black/15 lg:pl-6")}>
                <div className="flex items-baseline gap-3">
                  <span className="label text-black/45">{i + 1}</span>
                  <h3 className="text-lg font-medium">{h}</h3>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-black/60">{p}</p>
              </li>
            ))}
          </ol>

          <div className="mt-14 grid gap-10 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] lg:gap-16">
            <div>
              <p className="label text-black/50">One round: XLM at $0.1200, strike $0.1300</p>
              <dl className="mt-4 text-sm">
                {[
                  ["Premium received", "100.00"],
                  ["RFQ taker fee, 0.30%", "−0.30"],
                  ["Performance fee, 10%", "−9.97"],
                ].map(([k, v]) => (
                  <div key={k} className="flex justify-between border-b border-black/10 py-2">
                    <dt className="text-black/60">{k}</dt>
                    <dd className="num">{v}</dd>
                  </div>
                ))}
                <div className="flex items-baseline justify-between pt-3">
                  <dt className="font-medium">Net to depositors</dt>
                  <dd className="num text-3xl font-medium tracking-[-0.04em]">
                    89.73 <span className="text-base text-black/50">XLM</span>
                  </dd>
                </div>
              </dl>
            </div>
            <div>
              <p className="label text-black/50">At expiry, versus just holding the XLM</p>
              <ul className="mt-4">
                {SCENARIOS.map((r) => (
                  <li key={r.at} className="grid grid-cols-[6.5rem_1fr_5.5rem] items-center gap-4 border-b border-black/10 py-3 text-sm sm:grid-cols-[9rem_1fr_7rem]">
                    <span className="num">
                      {r.at} <span className="text-black/45">{r.move}</span>
                    </span>
                    <span className="relative h-2 bg-black/[0.06]">
                      <i
                        className="absolute inset-y-0 left-0"
                        style={{ width: `${Math.max(3, (Math.abs(r.vs) / 285.64) * 100)}%`, background: r.vs >= 0 ? "var(--up)" : "var(--down)" }}
                      />
                    </span>
                    <span className="num text-right font-medium">
                      {r.vs >= 0 ? "+" : "−"}${Math.abs(r.vs).toFixed(2)}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-5 max-w-[60ch] text-sm leading-relaxed text-black/60">
                About 0.9% a week, earned on the XLM itself. Rallies cost a call vault its upside, and crashes hit put vaults.{" "}
                <Link to="/docs/yield" className="font-medium text-black underline underline-offset-4">
                  Read the mechanics
                </Link>
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Fees */}
      <section id="fees" className="mx-auto max-w-[1240px] scroll-mt-20 px-4 py-24 sm:px-6 sm:py-32">
        <SectionHead index="03" title="Four numbers, capped in code.">
          Fees go to the protocol treasury and live in one contract. The admin can change a fee, but never above its hard cap.
        </SectionHead>
        <div className="mt-14 grid grid-cols-2 border-t lg:grid-cols-4">
          {FEES.map(([name, rate, cap, on], i) => (
            <div key={name} className={cn("border-b py-6 pr-4 lg:border-b-0 lg:px-6 lg:first:pl-0", i % 2 === 1 && "border-l pl-4", i > 0 && "lg:border-l")}>
              <div className="text-sm">{name}</div>
              <div className="num mt-8 text-5xl font-medium tracking-[-0.06em] sm:text-6xl">
                {rate}
                <span className="text-2xl text-muted-foreground">%</span>
              </div>
              <div className="label mt-3">cap {cap}%</div>
              <p className="mt-4 text-[13px] leading-relaxed text-muted-foreground">{on}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Contracts */}
      <section id="trust" className="mx-auto max-w-[1240px] px-4 pb-24 sm:px-6 sm:pb-32">
        <SectionHead index="04" title="Read the code, not the marketing.">
          A handful of Soroban contracts with more than a hundred unit, integration and randomized invariant tests. Testnet
          only, and not audited.
        </SectionHead>
        <ul className="mt-14 border-t">
          {contracts.map(([name, id, role]) => (
            <li key={id} className="grid grid-cols-[1fr_auto] items-baseline gap-x-6 gap-y-1 border-b py-3.5 text-sm sm:grid-cols-[14rem_1fr_auto]">
              <span className="num">{name}</span>
              <span className="col-start-1 text-muted-foreground sm:col-start-2">{role}</span>
              <a
                href={explorer("contract", id)}
                target="_blank"
                rel="noreferrer"
                aria-label={`${name} on the block explorer`}
                className="num col-start-2 row-span-2 row-start-1 inline-flex items-center gap-1 text-muted-foreground transition-colors hover:text-foreground sm:col-start-3 sm:row-span-1"
              >
                {short(id)} <ArrowUpRight className="size-3.5" />
              </a>
            </li>
          ))}
        </ul>
      </section>

      <footer className="border-t">
        <div className="mx-auto flex max-w-[1240px] flex-col gap-4 px-4 py-8 text-[13px] text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <span className="flex items-center gap-4">
            <Logo className="my-2 h-14" />
            <span className="label">Stellar testnet</span>
          </span>
          <span className="flex gap-6">
            <Link to="/docs" className="hover:text-foreground">Docs</Link>
            <Link to="/docs/risks" className="hover:text-foreground">Risks</Link>
            <Link to="/app/trade" className="hover:text-foreground">App</Link>
          </span>
        </div>
      </footer>
    </div>
  );
}
