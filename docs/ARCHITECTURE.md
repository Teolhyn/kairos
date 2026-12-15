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
  helpers/        logic (matching engine, ledger, oracle adapter, validation, vault sale)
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
- **Vaults** authorize their own nested calls with `authorize_as_current_contract`:
  - `core.write`, which pulls the collateral;
  - `rfq.execute`, in which the vault is the taker.

  Before selling, a roll checks the guards (strike distance against oracle spot, expiry window, minimum premium).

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
- **Keeper:** lists daily and weekly strike ladders, settles expired series, purges expired orders, and settles and rolls vaults.
- **Faucet:** sends test USDC, BTC and ETH.

Anyone can call `settle_series` and `settle_round`. If the keeper stops, the effect is that no new series get listed and the vaults stay idle. Funds remain fully redeemable.
