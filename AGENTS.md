# AGENTS.md

Guide for coding agents that review, run or change Kairos. People should start with the [README](README.md).

**What it is:** a fully collateralized options venue on Stellar testnet. Soroban contracts in Rust, plus a TypeScript SDK, relay and web app in a pnpm workspace.

**Live app:** https://kairos.hynnaconsulting.fi · **Hosted relay:** https://kairos.hynnaconsulting.fi/api · **Contract ids:** [`deployments/testnet.json`](deployments/testnet.json)

## Run it

`pnpm kairos` is interactive and exits with an error when there is no terminal. Agents should pass `--yes`.

```sh
# The web app on the live testnet venue. Needs Node 22+ and pnpm; no keys, no .env.
# installs, writes apps/web/.env.local, then exits
pnpm kairos --yes
# long-running, http://localhost:5173
pnpm --filter @kairos/web dev
```

Routes: `/` landing, `/app/trade`, `/app/directional`, `/app/vaults`, `/app/portfolio`, `/docs`. Pages show live data without a wallet. Trading needs a passkey (or a browser's virtual authenticator) or a wallet extension.

```sh
# A venue of your own. Also needs Rust, the wasm32v1-none target and the stellar CLI.
# show the plan first
pnpm kairos --goal venue --yes --dry-run
# about 10 minutes
pnpm kairos --goal venue --yes
# long-running: relay :8790, vault bot, web :5173
pnpm dev:all
```

The second command creates funded testnet accounts and **overwrites `deployments/testnet.json` and the secrets in `.env`** (it backs up `.env`). Do not run it in a checkout whose deployment someone uses, unless they ask for it.

## Verify it

Offline checks, no keys. CI runs the same ones:

```sh
pnpm install && pnpm typecheck && pnpm test && pnpm --filter @kairos/web build
pnpm test:contracts && pnpm lint:contracts && pnpm build:contracts
```

Live checks, read-only:

```sh
# {"ok":true,...}
curl -s https://kairos.hynnaconsulting.fi/api/health
# live rounds, auctions, history
curl -s https://kairos.hynnaconsulting.fi/api/vaults
stellar contract invoke --network testnet --send no \
  --source-account GC2QJSIA32IJRQS4LP2AYGZNY4K6IUDVLFOSVOPGQVGZ7CWOUCDS4GZQ \
  --id CDHZGCFKDV3WWVFQJI5XR6VHBHQRQUET74EHKT2ZKM5HZ2NSKCLGHRYF -- series_count
```

Example transactions for every feature are in the README under [Verify it on-chain](README.md#verify-it-on-chain). `pnpm e2e:testnet [book|rfq|vault|settle|smart]` trades for real on testnet. It needs the deployment's keys in `.env` and `pnpm dev:all` running, so it works only on your own venue.

## Where each claim lives

| Claim | Code | Tests |
|---|---|---|
| Every option is fully collateralized | `contracts/options-core/src/helpers/ledger.rs`, `contracts/shared/src/math.rs` | `contracts/integration-tests/tests/invariants.rs` |
| On-chain order book with price-time priority | `contracts/orderbook/src/helpers/{engine,matching}.rs` | `contracts/orderbook/src/test/` |
| Atomic RFQ through Soroban authorization | `contracts/rfq/src/contract.rs`, `packages/sdk/src/rfq.ts` | `contracts/rfq/src/test/test_execute.rs` |
| Vaults price their options on-chain | `contracts/shared/src/pricing.rs`, `contracts/vault/src/helpers/auction.rs` | `contracts/vault/src/test/test_auction.rs` |
| Settlement against Reflector (SEP-40) | `contracts/options-core/src/helpers/oracle.rs` | `contracts/options-core/src/test/test_settlement.rs` |
| Exits stay open while paused | `contracts/options-core/src/contract.rs` | `contracts/options-core/src/test/test_admin.rs` |
| Fee sponsor cannot authorize anything itself | `apps/relay/src/sponsor-policy.ts` | `apps/relay/test/sponsor-policy.test.ts` |
| Passkey wallets | `apps/web/src/lib/passkey.ts`, `apps/relay/src/wallets.ts` | `pnpm e2e:testnet smart` (with an Ed25519 key in place of a passkey) |

Known limits are listed in the README under [Unfinished, mocked or simplified](README.md#unfinished-mocked-or-simplified), and trust assumptions in [docs/RISKS.md](docs/RISKS.md). In short: testnet only, not audited, one admin key, our own test assets and one demo market maker.

## Layout

- `contracts/*`: `shared` (types, interfaces, math, pricing), `options-core`, `orderbook`, `rfq`, `vault`, `mock-oracle` (tests only), `integration-tests`
- `packages/sdk`: typed client, generated bindings, math that mirrors the contracts, RFQ signing
- `apps/relay`: `index.ts` (HTTP API and loops), `keeper.ts`, `maker.ts`, `faucet.ts`, `sponsor.ts`; standalone bots `bot.ts` and `vault-bot.ts`
- `apps/web`: React and Vite
- `scripts/`: `kairos/` (guided setup), `setup-testnet.ts`, `server/` (deploy to your own server)
- `docs/`: [how it works](docs/HOW-IT-WORKS.md), [architecture](docs/ARCHITECTURE.md), [yield](docs/YIELD.md), [fees](docs/FEES.md), [risks](docs/RISKS.md), [market making](docs/MARKET-MAKING.md), [vault bot](docs/VAULT-BOT.md)

## Units

- Token amounts, option amounts, strikes and prices are integers with 7 decimals: `1091977` is 0.1091977.
- Fees and volatility are in basis points. Expiries are Unix seconds.
- `OptionKind`: 0 call, 1 put, 2 call spread, 3 put spread. `Side`: 0 buy, 1 sell.
- A call locks and pays the underlying. Puts and spreads lock and pay USDC.
- `/markets` returns prices as plain decimals. `/vaults` returns contract integers, mostly as strings.

## When you change code

- **Contracts:** `contract.rs` holds thin entrypoints, `helpers/` the logic. Only `storage.rs` touches storage. Every division states its rounding direction, always in favour of the pool.
- **Math exists twice.** A change to `contracts/shared/src/{math,pricing}.rs` needs the same change in `packages/sdk/src/{math,pricing}.ts`.
- **Error codes are stable.** The SDK maps them in `packages/sdk/src/errors.ts`.
- **Do not edit `packages/sdk/src/bindings` by hand.** Run `pnpm build:contracts && pnpm bindings`.
- **Never commit** `.env*`, `.stellar-keys/`, `.kairos-*-key*` or `*.config.json` of the bots. They are gitignored.
- Run the offline checks above before you finish.
