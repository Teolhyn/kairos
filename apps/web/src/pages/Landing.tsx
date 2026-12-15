import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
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
      "Deposit once. Each round the vault writes out-of-the-money options against your deposit and sells them to market makers over RFQ. The premium is your yield, and on-chain guards bound every strike the keeper picks.",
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
function Glyph({ pnl, className }: { pnl: (s: number) => number; className?: string }) {
  const pts = Array.from({ length: 25 }, (_, i) => {
    const s = 70 + (60 * i) / 24;
    return `${(i * 28) / 24},${(10 - pnl(s) * (8 / 25)).toFixed(2)}`;
  });
  return (
    <svg viewBox="-1 0 30 20" className={cn("h-5 w-7 shrink-0 overflow-visible", className)} aria-hidden>
      <line x1="0" x2="28" y1="10" y2="10" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1" />
      <polyline points={pts.join(" ")} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" />
    </svg>
  );
}

function SectionHead({ kicker, title, children }: { kicker: string; title: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:items-end lg:gap-16">
      <div>
        <p className="mb-4 text-sm font-medium text-signal">{kicker}</p>
        <h2 className="font-display text-[calc(2.25rem*var(--display-scale))] text-balance sm:text-[calc(3rem*var(--display-scale))]">{title}</h2>
      </div>
      <p className="max-w-[60ch] text-[15px] leading-relaxed text-muted-foreground">{children}</p>
    </div>
  );
}

const STEPS = [
  ["You deposit 10,000 XLM", "Between rounds, shares are minted right away. During a round, your deposit waits for the next one."],
  [
    "The vault sells a weekly call 8% above spot",
    "Writing and selling happen in one transaction: the vault's XLM is locked as collateral and a market maker pays the premium in XLM over RFQ.",
  ],
  ["At expiry, the oracle fixes the price", "Below the strike, the vault keeps everything plus the premium. Above it, the vault pays only the difference."],
  ["Stay for the next round, or leave", "Queued withdrawals are paid at the closing share price, and every round's result is recorded on-chain."],
];

const FEES = [
  ["Taker", "0.30%", "1.00%", "Premium of every order book or RFQ fill"],
  ["Maker", "0", "none", "Resting orders are free"],
  ["Settlement", "0.10%", "0.50%", "In-the-money payout at redemption"],
  ["Vault performance", "10%", "30%", "Premium a vault earns each round"],
];

export function Landing() {
  const [active, setActive] = useState(2);
  const { snap, vaults } = useLive();
  const product = PRODUCTS[active];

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
    ...deployment.underlyings.map((u): [string, string] => [u, snap ? px(snap.spots[u]) : "–"]),
    ["Live series", snap ? String(stats.series) : "–"],
    ["Open interest", snap ? `$${nf(stats.oiUsd, 0)}` : "–"],
    ["In vaults", vaults ? `$${nf(stats.tvl, 0)}` : "–"],
    ["Fills", snap ? String(stats.trades) : "–"],
  ];

  const contracts = [
    ["options-core", deployment.contracts.core, "Series, collateral, settlement and fees"],
    ["orderbook", deployment.contracts.orderbook, "Central limit order book"],
    ["rfq", deployment.contracts.rfq, "Signed quotes, filled atomically"],
    ...deployment.vaults.map((v) => [v.name.toLowerCase().replace(/ /g, "-"), v.id, "Option vault"]),
    ["oracle", deployment.oracle.address, deployment.oracle.kind === "reflector" ? "Reflector price feed (SEP-40)" : "Mock price feed (SEP-40)"],
  ];

  return (
    <div className="min-h-dvh bg-background">
      <SiteHeader />

      {/* Hero: copy on the left, the payoff instrument on chart paper on the right. */}
      <section className="mx-auto grid max-w-6xl grid-cols-1 gap-12 px-4 pt-12 pb-16 sm:px-6 sm:pt-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,32rem)] lg:gap-16 lg:pb-24">
        <div className="flex flex-col justify-center">
          <h1 className="font-display text-[calc(clamp(3.25rem,8vw,5.75rem)*var(--display-scale))] leading-[0.98]">
            Options,
            <br />
            <em className="text-signal [font-style:var(--em-style)]">settled</em> on Stellar.
          </h1>
          <p className="mt-7 max-w-[48ch] text-base leading-relaxed text-muted-foreground sm:text-lg">
            An order book, request-for-quote execution, option vaults and defined-risk directional trades. Every option is
            fully collateralized and paid out at an oracle price, and the whole venue runs in smart contracts.
          </p>
          <div className="mt-9 flex flex-wrap items-center gap-x-7 gap-y-3">
            <Button asChild size="lg" className="h-11 px-6">
              <Link to="/app/trade">Start trading</Link>
            </Button>
            <Link to="/app/vaults" className="text-sm font-medium underline decoration-signal decoration-2 underline-offset-[6px] hover:decoration-4">
              Earn with vaults
            </Link>
          </div>
        </div>

        <figure className="min-w-0">
          <div className="bg-graph rounded-md border border-[var(--grid)] p-4 sm:p-5">
            <figcaption className="mb-2 flex justify-between gap-4 text-xs text-muted-foreground">
              <span>Profit and loss at expiry</span>
              <span className="font-medium text-foreground">{product.name}</span>
            </figcaption>
            <PayoffChart pnl={product.pnl} lo={70} hi={130} spot={100} marks={product.marks} animate yRange={[-25, 25]} height={280} format={(n) => n.toFixed(0)} />
          </div>
          <ol className="mt-3 border-t">
            {PRODUCTS.map((p, i) => (
              <li key={p.key} className="border-b">
                <button
                  onMouseEnter={() => setActive(i)}
                  onFocus={() => setActive(i)}
                  onClick={() => setActive(i)}
                  aria-pressed={i === active}
                  className={cn(
                    "flex w-full items-center gap-3 py-2.5 text-left text-sm transition-[padding,box-shadow,color] duration-150 focus-visible:outline-offset-[-2px]",
                    i === active ? "pl-3 font-medium text-foreground shadow-[inset_3px_0_0_var(--signal)]" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span className="num w-5 text-xs text-muted-foreground">{String(i + 1).padStart(2, "0")}</span>
                  <Glyph pnl={p.pnl} className={i === active ? "text-signal" : "opacity-60"} />
                  {p.name}
                </button>
              </li>
            ))}
          </ol>
          <p className="mt-3 min-h-[4lh] text-sm leading-relaxed text-muted-foreground">{product.line}</p>
        </figure>
      </section>

      {/* Live data */}
      <div className="dark border-y bg-background text-foreground" aria-label="Live venue data">
        <div className="scrollbar-none mx-auto flex max-w-6xl gap-8 overflow-x-auto px-4 py-4 text-sm whitespace-nowrap sm:px-6">
          {ticker.map(([k, v]) => (
            <span key={k} className="text-muted-foreground">
              {k} <b className="num ml-1.5 font-semibold text-signal">{v}</b>
            </span>
          ))}
          <span className="ml-auto pl-8 text-muted-foreground">Stellar testnet</span>
        </div>
      </div>

      {/* Venue: a 2×2 board, each route with the payoff it is best at. */}
      <section id="venue" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-20 sm:px-6 sm:py-28">
        <SectionHead kicker="The venue" title="One clearing house, four ways in.">
          Every route settles through the same core contract. It holds the collateral, mints the long to the buyer and the
          short to the writer, and pays out at the oracle price after expiry. Writers lock the most an option can ever pay,
          so nobody gets liquidated and losses are never shared out.
        </SectionHead>
        <div className="mt-12 grid gap-px overflow-hidden rounded-md border bg-border sm:mt-16 md:grid-cols-2">
          {VENUES.map((v, i) => (
            <article key={v.title} className="flex flex-col bg-background p-6 sm:p-8">
              <div className="flex items-start justify-between gap-4">
                <h3 className="font-display text-[calc(1.75rem*var(--display-scale))]">{v.title}</h3>
                <span className="num text-sm text-signal">{String(i + 1).padStart(2, "0")}</span>
              </div>
              <p className="mt-4 max-w-[54ch] flex-1 text-[15px] leading-relaxed text-muted-foreground">{v.body}</p>
              <dl className="mt-6 grid grid-cols-3 gap-4 border-t pt-4 text-sm">
                {v.spec.map(([k, val]) => (
                  <div key={k} className="min-w-0">
                    <dt className="text-xs text-muted-foreground">{k}</dt>
                    <dd className="mt-1 font-medium">{val}</dd>
                  </div>
                ))}
              </dl>
            </article>
          ))}
        </div>
      </section>

      {/* Yield: the round as a timeline, then the arithmetic. */}
      <section id="yield" className="scroll-mt-20 border-y bg-card">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6 sm:py-28">
          <SectionHead kicker="Where the yield comes from" title="Somebody pays for convexity.">
            Vault yield is option premium: cash that traders pay for crash insurance or for leveraged upside. Nothing is
            emitted, borrowed or subsidized. In return the vault gives up the rally beyond its strike (calls), or buys the
            dip at its strike (puts).
          </SectionHead>

          <ol className="relative mt-14 grid gap-8 sm:mt-16 md:grid-cols-4 md:gap-6">
            <span aria-hidden className="absolute top-[7px] right-0 left-0 hidden h-px bg-border md:block" />
            {STEPS.map(([h, p], i) => (
              <li key={h} className="relative grid grid-cols-[1.5rem_1fr] gap-3 md:block">
                <span className="relative mt-1 block size-3.5 rounded-full border-2 border-signal bg-card md:mt-0" aria-hidden />
                <div className="md:mt-5">
                  <p className="num text-xs text-signal">Step {i + 1}</p>
                  <h4 className="mt-1 font-semibold">{h}</h4>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{p}</p>
                </div>
              </li>
            ))}
          </ol>

          <div className="mt-16 grid gap-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:items-start">
            <div className="rounded-md bg-background p-5">
              <p className="mb-3 text-sm text-muted-foreground">One round, with XLM at $0.1200 and the strike at $0.1300</p>
              {[
                ["Premium received", "100.00 XLM"],
                ["RFQ taker fee (0.30%)", "−0.30"],
                ["Performance fee (10%)", "−9.97"],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between py-1 text-sm">
                  <span className="text-muted-foreground">{k}</span>
                  <span className="num">{v}</span>
                </div>
              ))}
              <div className="mt-2 flex justify-between border-t-2 border-foreground pt-2 font-semibold">
                <span>Net to depositors</span>
                <span className="num bg-signal px-1 text-signal-foreground">89.73 XLM</span>
              </div>
            </div>
            <div className="overflow-x-auto rounded-md bg-background">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="px-4 py-2.5 font-normal">XLM at expiry</th>
                    <th className="px-4 py-2.5 text-right font-normal">Vault ends with</th>
                    <th className="px-4 py-2.5 text-right font-normal">Versus holding</th>
                  </tr>
                </thead>
                <tbody className="num divide-y">
                  {[
                    ["$0.1100 (−8%)", "10,089.73 XLM", "+$9.87", true],
                    ["$0.1300 (+8%)", "10,089.73 XLM", "+$11.66", true],
                    ["$0.1600 (+33%)", "8,214.73 XLM", "−$285.64", false],
                  ].map(([a, b, c, up]) => (
                    <tr key={String(a)}>
                      <td className="px-4 py-2.5">{a}</td>
                      <td className="px-4 py-2.5 text-right">{b}</td>
                      <td className={cn("px-4 py-2.5 text-right font-medium", up ? "text-up" : "text-down")}>{c}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <p className="mt-5 max-w-[60ch] text-sm leading-relaxed text-muted-foreground">
            About 0.9% a week, earned on the XLM itself, in exchange for the upside beyond the strike. Rallies cost a call
            vault its upside, and crashes hit put vaults.{" "}
            <Link to="/docs/yield" className="font-medium text-foreground underline decoration-signal decoration-2 underline-offset-4">
              Read the full mechanics
            </Link>
          </p>
        </div>
      </section>

      {/* Fees: four figures on one board. */}
      <section id="fees" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-20 sm:px-6 sm:py-28">
        <SectionHead kicker="Protocol fees" title="Four numbers, capped in code.">
          All fees go to the protocol treasury and are set in one contract. The admin can change a fee, but never above its
          hard cap.
        </SectionHead>
        <div className="mt-12 grid grid-cols-2 gap-px overflow-hidden rounded-md border bg-border sm:mt-16 lg:grid-cols-4">
          {FEES.map(([name, rate, cap, on]) => (
            <div key={name} className="flex flex-col bg-background p-5 sm:p-6">
              <div className="text-sm font-medium">{name}</div>
              <div className="font-display num mt-6 text-[calc(3rem*var(--display-scale))] text-signal">{rate}</div>
              <div className="mt-2 text-xs text-muted-foreground">Hard cap {cap}</div>
              <p className="mt-6 border-t pt-3 text-sm text-muted-foreground">{on}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Contracts */}
      <section id="trust" className="border-t">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6 sm:py-28">
          <SectionHead kicker="Contracts" title="Read the code, not the marketing.">
            The venue is a handful of Soroban contracts with more than a hundred unit, integration and randomized invariant
            tests. It runs on testnet only and has not been audited.
          </SectionHead>
          <ul className="mt-12 divide-y rounded-md bg-card sm:mt-16">
            {contracts.map(([name, id, role]) => (
              <li key={id} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-0.5 px-4 py-3.5 text-sm sm:grid-cols-[12rem_1fr_auto] sm:px-5">
                <span className="font-semibold">{name}</span>
                <span className="col-start-1 text-muted-foreground sm:col-start-2">{role}</span>
                <a
                  href={explorer("contract", id)}
                  target="_blank"
                  rel="noreferrer"
                  className="num col-start-2 row-span-2 row-start-1 inline-flex items-center gap-1 text-muted-foreground hover:text-foreground sm:col-start-3 sm:row-span-1"
                  aria-label={`${name} on the block explorer`}
                >
                  {short(id)} <ArrowUpRight className="size-3.5" />
                </a>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <footer className="border-t">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <span className="flex items-center gap-3">
            <Logo className="text-foreground" /> Running on Stellar testnet
          </span>
          <span className="flex gap-5">
            <Link to="/docs" className="hover:text-foreground">Docs</Link>
            <Link to="/docs/risks" className="hover:text-foreground">Risks</Link>
            <Link to="/app/trade" className="hover:text-foreground">App</Link>
          </span>
        </div>
      </footer>
    </div>
  );
}
