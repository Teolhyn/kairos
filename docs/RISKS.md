# Risks and trust assumptions

Kairos runs on testnet and **has not been audited**. Do not use it with real funds.

## What the contracts guarantee

- **Full collateralization.** Every long is backed by the most it can ever pay out, held in `options-core`. Rounding always favours the pool: holders' payouts round down and writers' deductions round up. A randomized invariant test checks `collateral ≥ payouts` and `longs == shorts` after every step of hundreds of random operations.
- **Exits stay open.** A pause stops new writing, listing and matching. It never stops closing, transfers, escrow refunds, settlement or redemption.
- **Quotes can't be altered or replayed.** The maker authorizes `execute` with the exact quote as its argument, and each `(maker, id)` fills at most once. A cancelled quote stays cancelled for good, whatever its `valid_until`.
- **Fixed price source.** Each series settles against the oracle it was listed with, at an expiry aligned to that oracle's records.
- **Vault guards.** A round may only start on a series of the vault's kind and collateral, between 3% and 15% out of the money against oracle spot, inside the expiry window. Every fill checks again that the strike is still at least 3% out of the money, that the oracle is fresh, that spot has not moved more than 1.5% since the auction priced, and that sales have not closed (the last hour before expiry). The price never drops below the floor.

## What you trust

| Party | Can | Cannot |
|---|---|---|
| Admin | Set fees within the caps, add or reconfigure underlyings (new series only), upgrade contracts, set a settlement price **24h after expiry, only while the series' oracle has no price for it** | Change a fixed settlement price, redirect a listed series to another oracle, exceed the fee caps. **An upgrade can replace any contract's code, so until upgrades sit behind a multisig and timelock the admin can, in effect, move user funds.** |
| Guardian | Pause new activity | Unpause, or block exits |
| Keeper | List series | Anything in a vault: rounds are started, bought, re-priced and settled by anyone |
| Whoever starts a vault round | Choose the series, within the guards | Pick a strike outside the band, set the price or the volatility, or sell below the floor |
| Reflector oracle | Determine the settlement price | n/a |
| Relay / market maker | Choose what to quote, or stop quoting | Fill anything you did not sign |
| Fee sponsor (relay) | Submit and pay for your passkey wallet's calls, or refuse to | Change a call your wallet signed, or authorize anything for it |

## Market risks

- Option sellers, including vaults, can lose much more than one round's premium in a large move.
- Option buyers lose the whole premium if the option expires out of the money.
- Order book and RFQ liquidity on testnet comes from one demo market maker.
- A vault round nobody buys earns nothing: unsold collateral sits idle until the round ends. Nobody backstops it.
- A vault values its option from about 100 minutes of oracle prices. That realized volatility is noisy and can miss what the market expects; it is scaled and clamped, and the auction runs from above the value to below it, but a vault can still sell cheap after a calm stretch.
- Vault auction parameters (value multiples, volatility scaling and bounds, duration, guards) are set by the admin, within hard caps in the contract.
- Upgrades are admin-controlled. On mainnet this should be a multisig behind a timelock.
- Passkey wallets depend on the relay to submit their transactions. While it is down they cannot trade, but their positions and collateral stay in the contracts. The wallet contract and its passkey verifier are OpenZeppelin's and are not audited either.
