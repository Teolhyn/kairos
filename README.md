# Kairos

[![CI](https://github.com/Teolhyn/kairos/actions/workflows/ci.yml/badge.svg)](https://github.com/Teolhyn/kairos/actions/workflows/ci.yml)

An options venue on Stellar where every step happens on-chain: an order book, request-for-quote, vaults that earn premium, and spreads with a known worst case. All of it settles against the Reflector oracle. You can trade from a passkey, with no wallet extension and no gas.

**[Open the app](https://kairos.hynnaconsulting.fi)** (testnet), or run it yourself with one command:

```sh
git clone https://github.com/Teolhyn/kairos.git && cd kairos
pnpm kairos
```

Kairos is not audited; see [what you trust](docs/RISKS.md).

**Contents:** [Try it in a minute](#try-it-in-a-minute) · [How to run](#how-to-run) · [Verify it on-chain](#verify-it-on-chain) · [Who it is for](#who-it-is-for) · [How it works](#how-it-works) · [What is new on Stellar](#what-is-new-on-stellar) · [Status](#status) · [Unfinished, mocked or simplified](#unfinished-mocked-or-simplified) · [Tests](#tests) · [Repository](#repository) · [Fees](#fees)

Reviewing with a coding agent? Point it at [AGENTS.md](AGENTS.md).

## Try it in a minute

1. Open the app and choose **Create a passkey wallet**. Confirm with Face ID, Touch ID or a security key.
2. Click **Get test funds**. In about half a minute the wallet receives test USDC, XLM, BTC, ETH, SOL and XRP. It needs no trustlines and no XLM for fees, because Kairos pays them.
3. Buy a call on **Trade**, or pick **Up** or **Down** on **Directional**.
4. Find the position in **Portfolio**. It shows the value now, your P&L and what selling would return.

A browser wallet (Freighter, xBull, Lobstr…) works too. The [getting started guide](docs/GETTING-STARTED.md) has the details.

## How to run

```sh
pnpm kairos
```

This is the only command you need, even on a fresh clone. It installs the dependencies, asks what you want to do, and suggests a default for every answer. It shows its plan before it changes anything, and backs up an existing `.env`.

| Choice | What you get | Needs |
|---|---|---|
| **Try the app** (default) | The web app on your computer, on the live testnet contracts and the hosted relay. No keys, no `.env` | Node 22 or later, pnpm |
| **Deploy my own venue** | Everything fresh on testnet in about ten minutes: your own contracts, seeded vaults, relay, market maker, vault bot and web app. It generates and funds the keys, or takes yours | Also Rust and the `stellar` CLI |
| **Run a market maker** | A bot that quotes the order book from your own testnet account | Node 22 or later, pnpm |
| **Connect the deployment in this repo** | Its relay and web app, if you hold its keys | Node 22 or later, pnpm |

The web app opens at <http://localhost:5173>. Create a passkey wallet or connect a browser wallet, then click **Get test funds**. A passkey belongs to one domain, so a wallet you made on the hosted app does not open on `localhost`; create a new one there.

| Option | What it does |
|---|---|
| `--goal explore` | Skips the first question. The goals are `explore`, `venue`, `maker` and `keys`, in the order of the table |
| `--dry-run` | Shows the plan and changes nothing |
| `--yes` | Asks nothing and takes every default. It sets things up, then prints the start command instead of running it |
| `--no-motion` | No animation |
| `--help` | Lists the options |

### Prerequisites

- **Always:** [Node](https://nodejs.org) 22 or later and [pnpm](https://pnpm.io/installation).
- **To build, test or deploy the contracts:** [Rust](https://rustup.rs) with the `wasm32v1-none` target (`rustup target add wasm32v1-none`) and the [`stellar` CLI](https://developers.stellar.org/docs/tools/cli/install-cli). CI uses CLI 30.0.1.

`pnpm kairos` checks for these when you deploy, and offers to add the target.

### Without prompts

For scripts, CI and coding agents. This runs the web app against the live testnet venue:

```sh
# installs, then points the web app at the hosted relay
pnpm kairos --yes
# http://localhost:5173
pnpm --filter @kairos/web dev
```

And this deploys and starts your own venue:

```sh
# builds, deploys, seeds; writes .env and deployments/testnet.json
pnpm kairos --goal venue --yes
# web app, relay with its market maker, vault bot
pnpm dev:all
```

Deploying replaces the addresses in `deployments/testnet.json` with yours. `git checkout deployments/testnet.json` brings back the live ones.

### Step by step

The same steps as separate commands:

```sh
pnpm install
# wasm
pnpm build:contracts
# keys, test assets, deploy and wire everything
pnpm setup:testnet
# relay with its market maker on :8790, vault bot, web on :5173
pnpm dev:all
```

| Command | What it does |
|---|---|
| `pnpm dev` | `dev:all` without the vault bot |
| `pnpm vault-bot` | Starts, re-prices and settles vault rounds ([docs](docs/VAULT-BOT.md)) |
| `pnpm maker` | Your own market maker, from one config file ([docs](docs/MARKET-MAKING.md)) |
| `pnpm bindings` | Regenerates `packages/sdk/src/bindings` from the contracts |
| `pnpm setup:testnet --mock-oracle` | Deploys without Reflector; the keeper pushes the prices |
| `pnpm setup:testnet --fresh` | Deploys with new keys instead of the ones in `.stellar-keys` |
| `scripts/server/deploy.sh user@server` | Installs the relay, vault bot and web app on a server that runs Caddy |

`pnpm dev`, `pnpm dev:all` and `pnpm e2e:testnet` need the `.env` that `pnpm setup:testnet` writes. To only run the web app, use **Try the app**.

### Environment variables

You never have to write these by hand: `pnpm kairos` and `pnpm setup:testnet` do it. **Try the app** needs no secrets. Every secret is a testnet key, and `.env` is gitignored.

| Variable, in `.env` | Needed by | What it is |
|---|---|---|
| `KEEPER_SECRET` | relay | Lists series and settles expired ones |
| `MAKER_SECRET` | relay | Quotes the book and signs RFQ fills |
| `ISSUER_SECRET` | relay | Issues the test assets, for the faucet |
| `SPONSOR_SECRET` | relay, optional | Pays the fees of passkey wallets. Without it, sponsoring is off |
| `MAKER2_SECRET` … `MAKER5_SECRET` | relay, optional | More accounts for book quotes |
| `ALICE_SECRET` | `pnpm e2e:testnet` | The demo trader |
| `ADMIN_SECRET` | admin scripts | Owns the contracts. The relay does not read it |
| `PORT` | relay, optional | Its port; 8790 by default |
| `BIND` | relay, optional | The address it listens on; all interfaces by default |
| `DISABLE` | relay, optional | Jobs to switch off: `keeper`, `maker` or `keeper,maker` |
| `DOMAIN` | `scripts/server` | Public hostname of your server |

Three more have their own place: `VITE_RELAY_URL` in `apps/web/.env.local` is the relay the web app talks to, and `KAIROS_MAKER_SECRET` and `KAIROS_VAULT_BOT_SECRET` can hold the keys of the standalone bots instead of their key files.

### If something does not work

| You see | Do this |
|---|---|
| The app opens but shows no prices | It is looking for a relay on `localhost:8790`. Run `pnpm kairos --goal explore` to use the hosted one |
| `KEEPER_SECRET missing` | `pnpm dev` runs a relay, which needs keys. Deploy your own venue, or use **Try the app** |
| `one drip per hour` | The faucet pays each address once an hour |
| A browser wallet cannot sign | Switch it to testnet and fund it with test XLM, or use a passkey wallet |
| A setup step failed | The whole output is in `kairos-setup.log`. Run `pnpm kairos` again; it keeps your keys |

## Verify it on-chain

### Contracts

| Contract | Address |
|---|---|
| options-core | [`CDHZGCFK…GHRYF`](https://stellar.expert/explorer/testnet/contract/CDHZGCFKDV3WWVFQJI5XR6VHBHQRQUET74EHKT2ZKM5HZ2NSKCLGHRYF) |
| orderbook | [`CB653ITI…EDNDO`](https://stellar.expert/explorer/testnet/contract/CB653ITINVIHGB7CE65TGBAOMULLNFJP6P34QBLASJL4KQDPEGMEDNDO) |
| rfq | [`CCV7EZ6K…UCUDFO`](https://stellar.expert/explorer/testnet/contract/CCV7EZ6K3IRTGQC4NCSO2ZYQI2VEXJU7RHQKCOZW6Y7N3P4OW2UCUDFO) |
| XLM Covered Call vault | [`CDDP33KV…Q3HTW`](https://stellar.expert/explorer/testnet/contract/CDDP33KV42LMKAZNPYA344IZ7ZYFH4AEUX3S4NIDSHK6EBW6EKRQ3HTW) |
| ETH Covered Call vault | [`CA3KXDJ5…IJ3RE`](https://stellar.expert/explorer/testnet/contract/CA3KXDJ5WSAT5C4JUZ2GSYWPW3EZC6ZGZRUUD53F3GNNUJPEIOCIJ3RE) |
| BTC Cash-Secured Put vault | [`CAMYKVJQ…RXODJCP`](https://stellar.expert/explorer/testnet/contract/CAMYKVJQKMCZCAJYEMV5FGCZM4W3EF5UD2Q4BNSFQ53AMVLR4RXODJCP) |
| Reflector oracle | [`CCYOZJCO…MJRN63`](https://stellar.expert/explorer/testnet/contract/CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63) |

All addresses are in [`deployments/testnet.json`](deployments/testnet.json). The hosted app uses the same ones.

### Transactions

One example of each step, all successful on testnet:

| What happened | Call | Transaction |
|---|---|---|
| A smart wallet buys a call on the order book; the fee sponsor pays | `orderbook.place_order` | [`7ae0095c…`](https://stellar.expert/explorer/testnet/tx/7ae0095ca53e47e8cc1a431db0fcd22837cb123fbcb73592394f363913fd28d3) |
| A smart wallet fills an RFQ quote that the maker co-signed | `rfq.execute` | [`45893dba…`](https://stellar.expert/explorer/testnet/tx/45893dbad0b31df48502f92b2cd8f79bb6697a811fd6ab0b7e86d2a0a8493834) |
| The bot opens XLM vault round 11, priced on-chain | `vault.start_round` | [`9e750bae…`](https://stellar.expert/explorer/testnet/tx/9e750baec914728e936be0c982b9cb2e960827d66c89e323687fad86f0cd88e2) |
| A smart wallet buys the calls of XLM vault round 10 | `vault.buy` | [`b2efdd41…`](https://stellar.expert/explorer/testnet/tx/b2efdd41af214e537ab4cb67512f05804525a959f58b80d0e02789c0f53baff6) |
| The ETH vault values its option again after spot moved | `vault.reprice` | [`8738a514…`](https://stellar.expert/explorer/testnet/tx/8738a514c091a4e51e56dfdd265d820ac4b26d1c8911e29ff2d37fd934ba4de6) |
| XLM vault round 10 settles and keeps its premium | `vault.settle_round` | [`9707a5f4…`](https://stellar.expert/explorer/testnet/tx/9707a5f4c6fcb5651a3be8f6261f16a7e7085253710f3695260ccbe54a00d029) |
| A series settles at the Reflector price (`manual: false`) | `core.settle_series` | [`dc66687d…`](https://stellar.expert/explorer/testnet/tx/dc66687d83ade40d8279d43f2d75147c47f1d885a790b66c7e3c6dbea96f2441) |
| A holder redeems in-the-money options, minus the 0.10% fee | `core.redeem` | [`b3cd6d8f…`](https://stellar.expert/explorer/testnet/tx/b3cd6d8f19342a90b58fd66910c1f349f549e66ced39b8c597b522bd9e360027) |
| The keeper lists a ladder of new series | `core.create_series_batch` | [`9e82da30…`](https://stellar.expert/explorer/testnet/tx/9e82da30714fb2b670c4267ad700ea37d60fcff1b6639ac34c5e14268fd3e856) |

### Ask the contracts yourself

These calls only read. They need the `stellar` CLI but no key, and `--send no` submits nothing:

```sh
ask() {
  stellar contract invoke --network testnet --send no \
    --source-account GC2QJSIA32IJRQS4LP2AYGZNY4K6IUDVLFOSVOPGQVGZ7CWOUCDS4GZQ --id "$@"
}
CORE=CDHZGCFKDV3WWVFQJI5XR6VHBHQRQUET74EHKT2ZKM5HZ2NSKCLGHRYF
VAULT=CDDP33KV42LMKAZNPYA344IZ7ZYFH4AEUX3S4NIDSHK6EBW6EKRQ3HTW

ask $CORE -- series_count
# Reflector price, 7 decimals
ask $CORE -- spot --underlying XLM
ask $CORE -- fees
# the live auction and its price now
ask $VAULT -- auction
# past rounds
ask $VAULT -- history
```

Or ask the hosted relay:

```sh
curl https://kairos.hynnaconsulting.fi/api/health
# rounds, auctions and history
curl https://kairos.hynnaconsulting.fi/api/vaults
# every series with book, fair value and Greeks
curl https://kairos.hynnaconsulting.fi/api/markets
```

## Who it is for

- **Holders of XLM, ETH or USDC who want yield.** A vault sells covered calls (XLM, ETH) or cash-secured BTC puts (USDC) on their deposit every round and passes the premium on ([where the yield comes from](docs/YIELD.md)).
- **Traders with a view.** Directional spreads cap the loss at the premium paid, and the upside is known before you buy. Nobody can be liquidated, because every option is fully collateralized.
- **Market makers.** They can quote the on-chain book or answer RFQs. The bundled bot runs from one config file ([run a market maker](docs/MARKET-MAKING.md)).
- **People without a crypto wallet.** A passkey replaces the seed phrase, the extension and the gas token.

## How it works

Each option is a **series**: an underlying (XLM, BTC, ETH, SOL or XRP), a kind (call, put, call spread or put spread), a strike and an expiry. Options are European and cash-settled.

1. **List.** The keeper lists strikes around the oracle price for the next two days and the next Friday, all expiring at 08:00 UTC.
2. **Write.** A seller locks the most the option can ever pay out in `options-core`. That mints a long for the buyer and a short for the seller. Nobody can be liquidated, because the collateral is already there.
3. **Trade.** Options change hands in one of three places:
   - the **order book**, for small orders at a visible price;
   - **RFQ**, where a market maker signs a firm quote for up to 4 legs and both sides settle in one transaction;
   - a **vault auction**, where a vault sells options against its depositors' collateral at a falling price.
4. **Settle.** After expiry anyone can call `settle_series`. It reads Reflector's price for the expiry's 5-minute bucket and fixes it for good.
5. **Pay out.** Holders `redeem` what the option is worth. Writers call `settle_short` and get back the rest of their collateral.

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

The contracts hold all funds and enforce all rules. The relay (`apps/relay`) is off-chain and adds convenience: market data, RFQ quotes, the keeper, the faucet and fee sponsoring. If it stops, funds stay redeemable, but nobody lists new series, and passkey wallets have to wait until a relay is back.

Read more: [how it works](docs/HOW-IT-WORKS.md), [where vault yield comes from](docs/YIELD.md), [architecture](docs/ARCHITECTURE.md), [risks and trust](docs/RISKS.md).

## What is new on Stellar

- **A fully on-chain options order book.** It has price-time priority, GTC, IOC and post-only orders, and sell-to-open (write and list in one call). See [`contracts/orderbook`](contracts/orderbook).
- **RFQ through Soroban authorization.** The maker signs `require_auth_for_args` over the exact quote. The taker submits a single atomic transaction of up to 4 legs, with no deposits and no key registry. See [`contracts/rfq`](contracts/rfq).
- **Vaults that price their own options.** A vault runs Black-Scholes on realized volatility from Reflector's price history, then sells in an on-chain Dutch auction from 1.3× to 0.6× that value. No keeper or market maker is needed. See [`contracts/vault`](contracts/vault) and [`pricing.rs`](contracts/shared/src/pricing.rs).
- **Spreads as first-class series.** Bull call and bear put spreads lock only their width as collateral and settle in USDC.
- **Passkey smart wallets with sponsored fees.** These are OpenZeppelin smart accounts. The relay's fee sponsor submits their calls, and it can authorize nothing itself. See [`sponsor-policy.ts`](apps/relay/src/sponsor-policy.ts) and [`passkey.ts`](apps/web/src/lib/passkey.ts).

## Status

| Feature | State | How to check |
|---|---|---|
| Order book trading | Live on testnet | [`orderbook` tests](contracts/orderbook/src/test), `pnpm e2e:testnet book`* |
| RFQ fills, 1–4 legs | Live on testnet | [`rfq` tests](contracts/rfq/src/test), `pnpm e2e:testnet rfq`* |
| Vault rounds and auctions (3 vaults) | Live on testnet | [`vault` tests](contracts/vault/src/test), `pnpm e2e:testnet vault`* |
| Settlement against Reflector | Live on testnet | [`settlement` tests](contracts/options-core/src/test/test_settlement.rs), `pnpm e2e:testnet settle`* |
| Passkey wallets, sponsored fees | Live on testnet | [sponsor policy tests](apps/relay/test/sponsor-policy.test.ts), `pnpm e2e:testnet smart`* |
| Solvency | Checked | [randomized invariants](contracts/integration-tests/tests/invariants.rs): collateral ≥ payouts and longs = shorts |

\* The end-to-end checks sign with the keys of the deployment, so run them on [your own venue](#how-to-run) with `pnpm dev:all` running.

## Unfinished, mocked or simplified

**Not done yet**

- **No audit.** The admin key can upgrade contracts, and there is no multisig or timelock yet. Until there is, the admin can in effect move user funds.
- **Testnet only.** There is no mainnet deployment.
- **Passkey wallets need the Kairos relay** to submit their transactions. Browser wallets do not.
- **No reproducible contract build.** The deployed contracts have the same interface as this code, but a build on your machine can give a different wasm hash.

**Mocked or for demo only**

- **Test assets.** USDC, BTC, ETH, SOL and XRP are tokens we issue on testnet, with no value. XLM is testnet XLM.
- **Liquidity.** Book and RFQ quotes come from one demo market maker that we run. It prices with Black-Scholes on a fixed volatility surface, not on market data.
- **`contracts/mock-oracle`** is for tests and for deployments with `--mock-oracle`. The live deployment uses Reflector.

**Simplified**

- **Vault volatility is noisy.** Vaults estimate it from about 100 minutes of oracle prices.
- **Manual settlement.** If Reflector has no price for an expiry, the admin can set one after 24 hours.

## Tests

None of these need keys, and [CI](https://github.com/Teolhyn/kairos/actions/workflows/ci.yml) runs them all:

```sh
pnpm install
# 54 TypeScript tests: SDK math, pricing, quoting, sponsor policy
pnpm test
pnpm typecheck
pnpm --filter @kairos/web build
# 114 contract tests: unit, full lifecycle, randomized invariants
pnpm test:contracts
# clippy -D warnings
pnpm lint:contracts
# wasm
pnpm build:contracts
```

`pnpm e2e:testnet` goes further and trades on testnet: a book trade, an RFQ fill, a vault auction buy, a settlement against Reflector and a smart wallet, checking the fees to the last stroop. Name steps to run only those: `book`, `rfq`, `vault`, `settle`, `smart`. It needs your own venue, and `settle` waits for a real expiry, which can take 40 minutes.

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

## Fees

| Fee | Rate | Cap |
|---|---|---|
| Taker (book, RFQ, vault auction) | 0.30% of premium | 1% |
| Maker | 0 | n/a |
| Settlement | 0.10% of the ITM payout | 0.5% |
| Vault performance | 10% of premium | 30% |

All fees go to the treasury address held in `options-core`. See [docs/FEES.md](docs/FEES.md).

## License

[Apache-2.0](LICENSE)
