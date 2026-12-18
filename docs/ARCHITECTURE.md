# Architecture

## Contract layout

Every contract follows the same structure:

```
src/
  lib.rs          module list only
  contract.rs     #[contractimpl]: thin entrypoints (auth, validation, helper call, event)
  storage.rs      DataKey and typed getters/setters with TTL bumps, the only place storage is touched
  events.rs       #[contractevent] definitions and emit helpers
  errors.rs       #[contracterror] codes
  types.rs        #[contracttype] structs owned by the contract
  helpers/        logic (matching engine, ledger, oracle adapter, validation, vault auction)
  test/           setup.rs fixtures plus one test_*.rs per feature
```

`kairos-shared` holds what crosses contract boundaries:

- `Series`, `Quote` and `FeeConfig`;
- `#[contractclient]` interfaces;
- the fixed-point math (`mul_div` with explicit rounding, `payoff`, `collateral_required`, `fee`).

Contracts call each other through these interfaces, not by importing each other's wasm. The TypeScript SDK mirrors the same math.

## Trust and authority

- **`options-core`** is the only contract that holds option collateral.
  - `write` and `transfer` need the owner's auth, and they work from any caller contract.
  - This is how the order book and RFQ move positions: the user authorizes the nested call within the same transaction.
- **Order book escrow** lives in the order book contract:
  - USDC for bids;
  - longs for asks, which it holds as a core position.
- **RFQ** never holds funds between transactions. `execute(quote, taker)` requires `maker.require_auth_for_args((quote,))` and `taker.require_auth()`. Both signatures cover the same invocation, and the `(maker, id)` nonce makes each quote single-use.
- **Vaults** sell each round in an on-chain Dutch auction. `buy` takes the buyer's payment and fee (in the buyer's auth tree), then calls `core.write(vault, …, buyer)` directly. The vault is the direct invoker of `write`, so that auth is implicit; it pre-authorizes only the nested collateral transfer with `authorize_as_current_contract`. At `start_round` and `reprice` the vault reads the underlying's oracle from `core.underlyings()`, fetches its last 20 records with `prices` and prices the option itself (`kairos_shared::pricing`: fixed-point Black-Scholes on realized volatility with the maker's smile); the auction runs between multiples of that value. Collateral is locked only as options sell. The buyer names the exact price per option it pays (at least the auction's price when the transaction lands), so the token transfers it authorizes during simulation match execution even though the price keeps falling.

  Starting a round checks the series (kind, collateral, OTM band, expiry window). Every fill checks the strike is still out of the money, the oracle is fresh and spot has not moved past the guard; `reprice` restarts the price path once it has.

## Smart wallets

A passkey wallet is an [OpenZeppelin smart account](https://github.com/stellar/smart-account-kit) with one WebAuthn signer. To Kairos it is just an `Address`, so every `require_auth` in the contracts works for it unchanged. Two things differ from a `G…` account:

- **It cannot be a transaction's source.** The wallet signs only its own authorization entries (address credentials, verified by its `__check_auth`). The relay's fee sponsor (`POST /sponsor`) puts the call in a transaction from its own account and pays the fee. The sponsor's signature covers only the envelope, so it refuses any authorization that would rely on it: entries with source-account credentials, calls to contracts other than Kairos's, and deployments of any code but the wallet's (`apps/relay/src/sponsor-policy.ts`).
- **Its passkey has to find it.** On a new device the browser knows only the passkey. smart-account-kit asks an indexer for the transaction that created the wallet, then checks that transaction, the wallet's code and its signer itself. The relay answers that lookup for Kairos wallets (`apps/relay/src/wallets.ts`). A wrong answer cannot connect anyone, because the kit rejects a wallet whose creation transaction does not check out.
- **It is a contract.** Core skips the position index for contracts, because the order book and vaults hold options for many users. The admin marks the wallet's code with `set_account_code`, and its instances are indexed like any account.

## Rounding

Every division states its direction. Results are rounded so that the pool can never pay out more than it holds:

- holder payouts round down;
- writer debits, required collateral and fees round up.

The randomized invariant test in `contracts/integration-tests/tests/invariants.rs` checks the following after thousands of mixed operations:

- for every series, the longs equal the shorts;
- the core's token balances equal the tracked collateral;
- any dust is bounded.

That dust (the gap between what writers are debited, rounded up, and what holders are paid, rounded down) is at most a stroop per position. It stays in the core and nothing sweeps it.

## Off-chain services

The relay (`apps/relay`) is a convenience. The protocol does not depend on it.

- **Market snapshot:** one request returns every series with its book top, fair value and Greeks.
- **RFQ desk:** the demo maker prices with Black-Scholes, applies a 4% spread and keeps quotes for 45 s. Before signing, it re-simulates the taker's transaction itself and refuses unless every authorization asked of the maker is exactly what its own quote requires. The taker, in turn, takes only the maker's signed entry from the reply and places it in its own transaction, so neither side signs anything the other built blindly.
- **Keeper:** lists daily and weekly strike ladders, settles expired series and purges expired orders.
- **Vault bot** (`pnpm vault-bot`, its own key): starts vault rounds, re-prices paused auctions and settles rounds. It never buys. None of these needs a role; see [Run the vault bot](VAULT-BOT.md).
- **Faucet:** sends test USDC and the underlyings. A smart wallet gets them, and XLM, through the token contracts.
- **Fee sponsor:** submits smart-wallet calls and pays their fees (see Smart wallets above).

Anyone can call `settle_series`, `start_round`, `reprice` and `settle_round`. If the keeper stops, no new series get listed, so vaults run out of series to sell. Funds remain fully redeemable.
