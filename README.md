# Kairos

[![CI](https://github.com/Teolhyn/kairos/actions/workflows/ci.yml/badge.svg)](https://github.com/Teolhyn/kairos/actions/workflows/ci.yml)

An options venue on Stellar where every step happens on-chain: an order book, request-for-quote, vaults that earn premium, and spreads with a known worst case. All of it settles against the Reflector oracle. You can trade from a passkey, with no wallet extension and no gas.

**[Open the app](https://kairos.hynnaconsulting.fi)** (testnet). It is not audited; see [what you trust](docs/RISKS.md).

## Try it in a minute

1. Open the app and choose **Create a passkey wallet**. Confirm with Face ID, Touch ID or a security key.
2. Click **Get test funds**. The wallet receives test USDC, XLM, BTC, ETH, SOL and XRP. It needs no trustlines and no XLM for fees, because Kairos pays them.
3. Buy a call on **Trade**, or pick **Up** or **Down** on **Directional**.
4. Find the position in **Portfolio**. It shows the value now, your P&L and what selling would return.

A browser wallet (Freighter, xBull, Lobstr…) works too. The [getting started guide](docs/GETTING-STARTED.md) has the details.

## Who it is for

- **Holders of XLM, ETH or USDC who want yield.** A vault sells covered calls (XLM, ETH) or cash-secured BTC puts (USDC) on their deposit every round and passes the premium on ([where the yield comes from](docs/YIELD.md)).
- **Traders with a view.** Directional spreads cap the loss at the premium paid, and the upside is known before you buy. Nobody can be liquidated, because every option is fully collateralized.
- **Market makers.** They can quote the on-chain book or answer RFQs. The bundled bot runs from one config file ([run a market maker](docs/MARKET-MAKING.md)).
- **People without a crypto wallet.** A passkey replaces the seed phrase, the extension and the gas token.

## What is new on Stellar

- **A fully on-chain options order book.** It has price-time priority, GTC, IOC and post-only orders, and sell-to-open (write and list in one call). See [`contracts/orderbook`](contracts/orderbook).
- **RFQ through Soroban authorization.** The maker signs `require_auth_for_args` over the exact quote. The taker submits a single atomic transaction of up to 4 legs, with no deposits and no key registry. See [`contracts/rfq`](contracts/rfq).
- **Vaults that price their own options.** A vault runs Black-Scholes on realized volatility from Reflector's price history, then sells in an on-chain Dutch auction from 1.3× to 0.6× that value. No keeper or market maker is needed. See [`contracts/vault`](contracts/vault) and [`pricing.rs`](contracts/shared/src/pricing.rs).
- **Spreads as first-class series.** Bull call and bear put spreads lock only their width as collateral and settle in USDC.
- **Passkey smart wallets with sponsored fees.** These are OpenZeppelin smart accounts. The relay's fee sponsor submits their calls, and it can authorize nothing itself. See [`sponsor-policy.ts`](apps/relay/src/sponsor-policy.ts) and [`passkey.ts`](apps/web/src/lib/passkey.ts).

## Status

| Feature | State | How to check |
|---|---|---|
| Order book trading | Live on testnet | [`orderbook` tests](contracts/orderbook/src/test), `pnpm e2e:testnet book` |
| RFQ fills, 1–4 legs | Live on testnet | [`rfq` tests](contracts/rfq/src/test), `pnpm e2e:testnet rfq` |
| Vault rounds and auctions (3 vaults) | Live on testnet | [`vault` tests](contracts/vault/src/test), `pnpm e2e:testnet vault` |
| Settlement against Reflector | Live on testnet | [`settlement` tests](contracts/options-core/src/test/test_settlement.rs), `pnpm e2e:testnet settle` |
| Passkey wallets, sponsored fees | Live on testnet | [sponsor policy tests](apps/relay/test/sponsor-policy.test.ts), `pnpm e2e:testnet smart` |
| Solvency | Checked | [randomized invariants](contracts/integration-tests/tests/invariants.rs): collateral ≥ payouts and longs = shorts |

Not done yet:

- **No audit.** The admin key can upgrade contracts, and there is no multisig or timelock yet.
- **Testnet only.** Book and RFQ liquidity comes from one demo market maker.
- **Passkey wallets need the Kairos relay** to submit their transactions.
- **Vault volatility is noisy.** Vaults estimate it from about 100 minutes of oracle prices.

## Deployed on testnet

| Contract | Address |
|---|---|
| options-core | [`CDHZGCFK…GHRYF`](https://stellar.expert/explorer/testnet/contract/CDHZGCFKDV3WWVFQJI5XR6VHBHQRQUET74EHKT2ZKM5HZ2NSKCLGHRYF) |
| orderbook | [`CB653ITI…EDNDO`](https://stellar.expert/explorer/testnet/contract/CB653ITINVIHGB7CE65TGBAOMULLNFJP6P34QBLASJL4KQDPEGMEDNDO) |
| rfq | [`CCV7EZ6K…UCUDFO`](https://stellar.expert/explorer/testnet/contract/CCV7EZ6K3IRTGQC4NCSO2ZYQI2VEXJU7RHQKCOZW6Y7N3P4OW2UCUDFO) |
| XLM Covered Call vault | [`CDDP33KV…Q3HTW`](https://stellar.expert/explorer/testnet/contract/CDDP33KV42LMKAZNPYA344IZ7ZYFH4AEUX3S4NIDSHK6EBW6EKRQ3HTW) |
| ETH Covered Call vault | [`CA3KXDJ5…IJ3RE`](https://stellar.expert/explorer/testnet/contract/CA3KXDJ5WSAT5C4JUZ2GSYWPW3EZC6ZGZRUUD53F3GNNUJPEIOCIJ3RE) |
| BTC Cash-Secured Put vault | [`CAMYKVJQ…RXODJCP`](https://stellar.expert/explorer/testnet/contract/CAMYKVJQKMCZCAJYEMV5FGCZM4W3EF5UD2Q4BNSFQ53AMVLR4RXODJCP) |
| Reflector oracle | [`CCYOZJCO…MJRN63`](https://stellar.expert/explorer/testnet/contract/CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63) |

All addresses are in [`deployments/testnet.json`](deployments/testnet.json).

```mermaid
flowchart LR
  traders([traders]) --> orderbook["<b>orderbook</b><br/>CLOB / tick"]
  traders --> rfq["<b>rfq</b><br/>signed quotes"]
  maker([maker]) -- "signs the exact quote<br/>(Soroban auth)" --> rfq
  vaults(["<b>vaults</b><br/>Dutch auction"]) --> core
  orderbook -- "write / transfer" --> core
  rfq -- "write / transfer" --> core
  core["<b>options-core</b><br/>series · longs/shorts · collateral<br/>settlement · redeem · fee schedule"]
  core -- price --> oracle[("Reflector SEP-40")]
  core -- fees --> treasury[(treasury)]
```

## Repository

| Path | What it is |
|---|---|
| `contracts/shared` | Types, cross-contract interfaces and fixed-point math, shared by every contract |
| `contracts/options-core` | Series registry, collateral ledger, oracle settlement and fees |
| `contracts/orderbook` | Order book with price-time priority (GTC, IOC and post-only orders, plus sell-to-open) |
| `contracts/rfq` | Atomic execution of maker-signed quotes, with up to 4 legs |
| `contracts/vault` | Covered-call and cash-secured-put vault that auctions each round on-chain, one instance per strategy |
| `contracts/mock-oracle` | SEP-40 oracle for tests |
| `contracts/integration-tests` | Full-venue lifecycle tests and randomized invariant tests |
| `packages/sdk` | TypeScript client, generated bindings, RFQ signing helpers and the Black-Scholes pricer |
| `apps/relay` | RFQ desk, demo market maker, keeper (listing, settling), vault bot, faucet and fee sponsor for smart wallets |
| `apps/web` | Landing page, trading terminal, vaults, directional products, portfolio and docs |
| `docs/` | [Getting started](docs/GETTING-STARTED.md), [how it works](docs/HOW-IT-WORKS.md), [yield](docs/YIELD.md), [fees](docs/FEES.md), [risks](docs/RISKS.md), [architecture](docs/ARCHITECTURE.md), [market making](docs/MARKET-MAKING.md) |

## Quickstart

```sh
pnpm kairos
```

That is the only command you need, even on a fresh clone. It installs the dependencies, asks what you want to do, and suggests a default for every answer:

| Choice | What you get | Needs |
|---|---|---|
| **Try the app** | The web app on your computer, on the live testnet venue | Node 22 or later, pnpm |
| **Deploy my own venue** | Everything fresh on testnet: your own contracts, seeded vaults, relay, market maker, vault bot and web app. It generates and funds the keys, or takes yours | Also Rust and the `stellar` CLI |
| **Run a market maker** | A bot that quotes the order book from your own account | Node 22 or later, pnpm |
| **Connect the deployment in this repo** | Its relay and web app, if you hold its keys | Node 22 or later, pnpm |

It shows its plan before it changes anything, and backs up an existing `.env`. `pnpm kairos --dry-run` only shows the plan, and `--help` lists the other options.

### Step by step

The same steps as separate commands. They need Rust with the `wasm32v1-none` target, the `stellar` CLI, Node 22 or later, and pnpm.

```sh
pnpm install
pnpm test:contracts        # unit, integration and invariant tests
pnpm lint:contracts        # clippy -D warnings
pnpm build:contracts       # wasm
pnpm bindings              # regenerate packages/sdk/src/bindings

pnpm setup:testnet         # keys, test assets, deploy and wire everything
pnpm dev:all               # relay with its market maker on :8790, vault bot, web on :5173
pnpm dev                   # the same without the vault bot
pnpm vault-bot             # starts and settles vault rounds, see docs/VAULT-BOT.md
pnpm e2e:testnet           # book trade, RFQ fill, vault auction buy, Reflector settlement, smart wallet
pnpm maker                 # your own market maker: one config file, see docs/MARKET-MAKING.md
```

`pnpm setup:testnet` writes two files:

- `deployments/testnet.json`: public contract ids.
- `.env`: testnet secrets for the keeper, maker, issuer, fee sponsor and a demo user. It is gitignored. Other settings in it, such as `PORT` and `DOMAIN`, are kept.

Use `--mock-oracle` to deploy without Reflector. In that mode the keeper pushes prices itself.

In the web app, create a passkey wallet or connect a browser wallet, then click **Get test funds**.

## Fees

| Fee | Rate | Cap |
|---|---|---|
| Taker (book, RFQ, vault auction) | 0.30% of premium | 1% |
| Maker | 0 | n/a |
| Settlement | 0.10% of the ITM payout | 0.5% |
| Vault performance | 10% of premium | 30% |

All fees go to the treasury address held in `options-core`. See [docs/FEES.md](docs/FEES.md).
