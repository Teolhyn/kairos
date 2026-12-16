# Kairos

An on-chain options venue on Stellar (Soroban). It offers:

- a central **limit order book**;
- **request-for-quote** execution with atomic multi-party signing;
- **option vaults** that earn yield;
- **defined-risk directional** spreads.

Every option is European, cash-settled and fully collateralized, and is settled against the Reflector oracle. A protocol fee is charged on fills, on settlement and on vault premium.

> Testnet only and not audited. See [docs/RISKS.md](docs/RISKS.md).

```
            ┌──────────────┐     ┌──────────────┐     ┌──────────────────────┐
  traders → │  orderbook   │     │     rfq      │ ←── │ maker signs exact    │
            │  CLOB / tick │     │ signed quotes│     │ quote (Soroban auth) │
            └──────┬───────┘     └──────┬───────┘     └──────────────────────┘
                   │ write / transfer   │ write / transfer
            ┌──────▼────────────────────▼───────┐        ┌──────────────────┐
  vaults ─→ │            options-core           │ ─────→ │ Reflector SEP-40 │
  (roll via │ series · longs/shorts · collateral│ price  └──────────────────┘
   rfq)     │ settlement · redeem · fee schedule│ ─────→ treasury (fees)
            └───────────────────────────────────┘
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
| `apps/relay` | RFQ desk, demo market maker, keeper (listing, settling), vault bot and faucet |
| `apps/web` | Landing page, trading terminal, vaults, directional products, portfolio and docs |
| `docs/` | [How it works](docs/HOW-IT-WORKS.md), [yield](docs/YIELD.md), [fees](docs/FEES.md), [risks](docs/RISKS.md), [architecture](docs/ARCHITECTURE.md), [market making](docs/MARKET-MAKING.md) |

## Quickstart

**Requirements:** Rust with the `wasm32v1-none` target, the `stellar` CLI, Node 22 or later, and pnpm.

```sh
pnpm install
pnpm test:contracts        # unit, integration and invariant tests
pnpm lint:contracts        # clippy -D warnings
pnpm build:contracts       # wasm
pnpm bindings              # regenerate packages/sdk/src/bindings

pnpm setup:testnet         # keys, test assets, deploy and wire everything
pnpm dev                   # relay on :8790 and web on :5173
pnpm e2e:testnet           # book trade, RFQ fill, vault auction buy, Reflector settlement
pnpm maker                 # your own market maker: one config file, see docs/MARKET-MAKING.md
```

`pnpm setup:testnet` writes two files:

- `deployments/testnet.json`: public contract ids.
- `.env`: testnet secrets for the keeper, maker, issuer and a demo user. It is gitignored.

Use `--mock-oracle` to deploy without Reflector. In that mode the keeper pushes prices itself.

In the web app, either connect a browser wallet or use a burner key, then click **Get test funds** in the account menu.

## Fees

| Fee | Rate | Cap |
|---|---|---|
| Taker (book, RFQ, vault auction) | 0.30% of premium | 1% |
| Maker | 0 | n/a |
| Settlement | 0.10% of the ITM payout | 0.5% |
| Vault performance | 10% of premium | 30% |

All fees go to the treasury address held in `options-core`. See [docs/FEES.md](docs/FEES.md).
