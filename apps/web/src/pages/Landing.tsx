import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { PayoffChart } from "../components/PayoffChart";
import { deployment, explorer } from "../lib/deployment";
import { nf, px, short } from "../lib/format";
import { relay, type Snapshot, type VaultRow } from "../lib/relay";
import "../styles/landing.css";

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
    n: "01",
    title: "Order book",
    body:
      "A fully on-chain central limit order book for every series, with price-time priority. Buy orders escrow USDC and sell orders escrow options. Sell-to-open writes the options and lists them in one signature.",
    spec: [
      ["Matching", "price-time, ≤16 fills/tx"],
      ["Orders", "GTC · IOC · post-only"],
      ["Fees", "maker 0 · taker 0.30%"],
    ],
  },
  {
    n: "02",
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
    n: "03",
    title: "Option vaults",
    body:
      "Deposit once. Each round the vault writes out-of-the-money options against your deposit and sells them to market makers over RFQ. The premium is your yield, and on-chain guards bound every strike the keeper picks.",
    spec: [
      ["Strategies", "covered call · cash-secured put"],
      ["Guards", "≥3% OTM, expiry window, min premium"],
      ["Fee", "10% of premium"],
    ],
  },
  {
    n: "04",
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

  return (
    <div className="landing">
      <header className="l-top">
        <Link to="/" className="wordmark" aria-label="Kairos home">
          <span className="glyph" aria-hidden>
            <svg viewBox="0 0 20 20">
              <path d="M1 15 H9 L19 3" />
            </svg>
          </span>
          Kairos
        </Link>
        <nav className="l-nav">
          <a href="#venue">Venue</a>
          <a href="#yield">Yield</a>
          <a href="#fees">Fees</a>
          <Link to="/docs">Docs</Link>
        </nav>
        <span className="net mono">Stellar testnet</span>
        <Link to="/app/trade" className="btn ink">
          Launch app
        </Link>
      </header>

      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow mono">An options venue on Stellar · Soroban</p>
          <h1>
            Options,
            <br />
            <em>settled</em> on Stellar.
          </h1>
          <p className="lede">
            Kairos brings together a central limit order book, request-for-quote execution, option vaults and defined-risk
            directional products. Every option is fully collateralized and settled by an oracle, and the whole venue runs
            in smart contracts.
          </p>
          <div className="ctas">
            <Link to="/app/trade" className="btn ink">
              Start trading <span aria-hidden>→</span>
            </Link>
            <Link to="/app/vaults" className="btn line">
              Earn with vaults
            </Link>
          </div>
        </div>

        <figure className="hero-fig">
          <figcaption className="fig-head mono">
            <span>P&amp;L at expiry</span>
            <span>{product.name}</span>
          </figcaption>
          <PayoffChart
            pnl={product.pnl}
            lo={70}
            hi={130}
            spot={100}
            marks={product.marks}
            animate
            yRange={[-25, 25]}
            height={300}
            format={(n) => n.toFixed(0)}
          />
          <ol className="products">
            {PRODUCTS.map((p, i) => (
              <li key={p.key}>
                <button
                  className={i === active ? "on" : ""}
                  onMouseEnter={() => setActive(i)}
                  onFocus={() => setActive(i)}
                  onClick={() => setActive(i)}
                >
                  <span className="mono">{String(i + 1).padStart(2, "0")}</span> {p.name}
                </button>
              </li>
            ))}
          </ol>
          <p className="fig-line">{product.line}</p>
        </figure>
      </section>

      <div className="ticker mono" aria-label="Live venue data">
        <div className="ticker-row">
          {deployment.underlyings.map((u) => (
            <span key={u}>
              {u} <b>{snap ? px(snap.spots[u]) : "—"}</b>
            </span>
          ))}
          <span>
            Live series <b>{snap ? stats.series : "—"}</b>
          </span>
          <span>
            Open interest <b>${snap ? nf(stats.oiUsd, 0) : "—"}</b>
          </span>
          <span>
            Vault TVL <b>${vaults ? nf(stats.tvl, 0) : "—"}</b>
          </span>
          <span>
            Fills <b>{snap ? stats.trades : "—"}</b>
          </span>
          <span>
            Oracle <b>{deployment.oracle.kind === "reflector" ? "Reflector" : "mock"}</b>
          </span>
        </div>
      </div>

      <section className="section" id="venue">
        <div className="section-head">
          <p className="eyebrow mono">The venue</p>
          <h2>
            One clearing house,
            <br />
            four ways in.
          </h2>
          <p className="aside">
            Every route below settles through the same core contract. It holds the collateral, mints the long to the buyer
            and the short to the writer, and pays out at the oracle price after expiry. Writers lock the most an option can
            ever pay, so there are no margin calls, no liquidations and no socialized losses.
          </p>
        </div>
        <div className="rows">
          {VENUES.map((v) => (
            <article key={v.n} className="row">
              <span className="row-n mono">{v.n}</span>
              <h3>{v.title}</h3>
              <p>{v.body}</p>
              <dl className="spec mono">
                {v.spec.map(([k, val]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{val}</dd>
                  </div>
                ))}
              </dl>
            </article>
          ))}
        </div>
      </section>

      <section className="section yield" id="yield">
        <div className="section-head">
          <p className="eyebrow mono">Where the yield comes from</p>
          <h2>
            Somebody pays for
            <br />
            <em>convexity.</em>
          </h2>
          <p className="aside">
            Vault yield is option premium: cash that traders pay for crash insurance or leveraged upside. Nothing is
            emitted, borrowed or subsidized. The vault sells that protection each round and keeps the premium. In return,
            it gives up the upside beyond the strike (calls) or buys the dip at the strike (puts).
          </p>
        </div>

        <div className="yield-grid">
          <ol className="steps">
            <li>
              <span className="mono">i.</span>
              <div>
                <h4>You deposit 10,000 XLM</h4>
                <p>Between rounds, shares are minted right away. During a round, your deposit waits for the next one.</p>
              </div>
            </li>
            <li>
              <span className="mono">ii.</span>
              <div>
                <h4>The vault sells a weekly call, 8% out of the money</h4>
                <p>
                  Writing and selling happen in one transaction: the vault's XLM is locked as collateral and a market maker
                  pays the premium in XLM over RFQ.
                </p>
              </div>
            </li>
            <li>
              <span className="mono">iii.</span>
              <div>
                <h4>Expiry: the oracle fixes the price</h4>
                <p>Below the strike, the vault keeps everything plus the premium. Above it, the vault pays only the difference.</p>
              </div>
            </li>
            <li>
              <span className="mono">iv.</span>
              <div>
                <h4>Repeat, or leave</h4>
                <p>Queued withdrawals are paid at the closing share price, and every round's result is recorded on-chain.</p>
              </div>
            </li>
          </ol>

          <div className="ledger">
            <table className="mono">
              <caption>One round · spot $0.1200 · strike $0.1300</caption>
              <tbody>
                <tr>
                  <th>Premium received</th>
                  <td>100.00 XLM</td>
                </tr>
                <tr>
                  <th>RFQ taker fee · 0.30%</th>
                  <td>−0.30</td>
                </tr>
                <tr>
                  <th>Performance fee · 10%</th>
                  <td>−9.97</td>
                </tr>
                <tr className="total">
                  <th>Net to depositors</th>
                  <td>89.73 XLM</td>
                </tr>
              </tbody>
            </table>
            <table className="mono outcomes">
              <thead>
                <tr>
                  <th>XLM at expiry</th>
                  <th>Vault ends with</th>
                  <th>vs. holding</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>$0.1100 · −8%</td>
                  <td>10,089.73 XLM</td>
                  <td className="up">+$9.87</td>
                </tr>
                <tr>
                  <td>$0.1300 · +8%</td>
                  <td>10,089.73 XLM</td>
                  <td className="up">+$11.66</td>
                </tr>
                <tr>
                  <td>$0.1600 · +33%</td>
                  <td>8,214.73 XLM</td>
                  <td className="down">−$285.64</td>
                </tr>
              </tbody>
            </table>
            <p className="note">
              About 0.9% a week, earned on the XLM itself, in exchange for upside beyond the strike. Rallies cost the vault
              its upside, and crashes hit put vaults.{" "}
              <Link to="/docs/yield">Read the full mechanics →</Link>
            </p>
          </div>
        </div>
      </section>

      <section className="section" id="fees">
        <div className="section-head">
          <p className="eyebrow mono">Protocol fees</p>
          <h2>Four numbers, capped in code.</h2>
          <p className="aside">
            All fees go to the protocol treasury and live in one contract. The admin can lower them but never above their
            hard caps.
          </p>
        </div>
        <table className="fees mono">
          <thead>
            <tr>
              <th>Fee</th>
              <th>Rate</th>
              <th>Cap</th>
              <th>Charged on</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Taker</td>
              <td>0.30%</td>
              <td>1.00%</td>
              <td>Premium of every book or RFQ fill</td>
            </tr>
            <tr>
              <td>Maker</td>
              <td>0</td>
              <td>—</td>
              <td>Resting liquidity is free</td>
            </tr>
            <tr>
              <td>Settlement</td>
              <td>0.10%</td>
              <td>0.50%</td>
              <td>In-the-money payout at redemption</td>
            </tr>
            <tr>
              <td>Vault performance</td>
              <td>10%</td>
              <td>30%</td>
              <td>Premium a vault earns each round</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section className="section" id="trust">
        <div className="section-head">
          <p className="eyebrow mono">Contracts</p>
          <h2>Read the code, not the marketing.</h2>
          <p className="aside">
            Five Soroban contracts, each split into entrypoints, logic, storage, events and errors, with 100+ unit,
            integration and randomized invariant tests. Testnet only, and not audited.
          </p>
        </div>
        <ul className="contracts mono">
          {[
            ["options-core", deployment.contracts.core, "series, collateral, settlement, fees"],
            ["orderbook", deployment.contracts.orderbook, "central limit order book"],
            ["rfq", deployment.contracts.rfq, "signed quotes, atomic fills"],
            ...deployment.vaults.map((v) => [v.name.toLowerCase(), v.id, "option vault"]),
            ["oracle", deployment.oracle.address, deployment.oracle.kind === "reflector" ? "Reflector SEP-40" : "mock SEP-40"],
          ].map(([name, id, role]) => (
            <li key={id}>
              <span>{name}</span>
              <span className="role">{role}</span>
              <a href={explorer("contract", id)} target="_blank" rel="noreferrer">
                {short(id)} ↗
              </a>
            </li>
          ))}
        </ul>
      </section>

      <footer className="l-foot">
        <span className="mono">Kairos · Stellar testnet · {new Date().getUTCFullYear()}</span>
        <span>
          <Link to="/docs">Docs</Link> · <Link to="/docs/risks">Risks</Link> · <Link to="/app/trade">App</Link>
        </span>
      </footer>
    </div>
  );
}
