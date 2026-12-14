# Risks and trust assumptions

Kairos runs on testnet and **has not been audited**. Do not use it with real funds.

## What the contracts guarantee

- **Full collateralization.** Every long is backed by the most it can ever pay out, held in `options-core`. Rounding always favours the pool: holders' payouts round down and writers' deductions round up. A randomized invariant test checks `collateral ≥ payouts` and `longs == shorts` across thousands of operations.
- **Exits stay open.** A pause stops new writing, listing and matching. It never stops closing, transfers, escrow refunds, settlement or redemption.
- **Quotes can't be altered or replayed.** The maker authorizes `execute` with the exact quote as its argument, and each `(maker, id)` fills at most once.
- **Vault guards.** Every roll checks the strike against oracle spot (at least 3% out of the money), the expiry window, the minimum premium and the series' collateral token.

## What you trust

| Party | Can | Cannot |
|---|---|---|
| Admin | Set fees within the caps, add underlyings, upgrade contracts, set a settlement price **24h after expiry if the oracle has none** | Move user funds, change a fixed settlement price, exceed the fee caps |
| Guardian | Pause new activity | Unpause, or block exits |
| Keeper | List series, choose vault strikes within the guards, accept quotes | Withdraw vault assets, sell options outside the guards |
| Reflector oracle | Determine the settlement price | n/a |
| Relay / market maker | Choose what to quote, or stop quoting | Fill anything you did not sign |

## Market risks

- Option sellers, including vaults, can lose much more than one round's premium in a large move.
- Option buyers lose the whole premium if the option expires out of the money.
- Order book and RFQ liquidity on testnet comes from one demo market maker.
- Upgrades are admin-controlled. On mainnet this should be a multisig behind a timelock.
