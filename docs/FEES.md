# Fees

All fees go to the protocol treasury, are set in one place (`options-core`), and are capped in code: no admin can raise them past the cap.

The treasury is the `treasury` address in the core's `FeeConfig` (`fees()` returns it; the admin changes it with `set_fees`). Each fee is paid in the token it is charged on: the premium token for book and RFQ fills (USDC), the vault's asset for vault auction fills (the underlying for covered calls, USDC for puts), the collateral token for settlement (USDC, or the underlying for calls), and the vault's asset for performance fees. `pnpm setup:testnet` sets the treasury to the admin account.

| Fee | Default | Hard cap | Charged on | Paid by |
|---|---|---|---|---|
| Taker | 0.30% | 1.00% | premium of every book fill, RFQ fill and vault auction fill | the taker (added to what it pays, or deducted from what it receives); in a vault auction, the buyer |
| Maker | 0 | n/a | n/a | n/a |
| Settlement | 0.10% | 0.50% | in-the-money payout at `redeem` | the long holder |
| Vault performance | 10% | 30% | premium a vault earns each round | the vault |

There are no deposit fees, no withdrawal fees, no management fees, and nothing is charged on writing or closing options. All fee math rounds up by at most one stroop (0.0000001 of the asset).

## Example

You buy 1 BTC call spread through RFQ for 3,000 USDC. It expires fully in the money and pays 10,000 USDC.

- RFQ taker fee: 3,000 × 0.30% = **9 USDC**
- Settlement fee: 10,000 × 0.10% = **10 USDC**
- Net profit: 10,000 − 10 − 3,000 − 9 = **6,981 USDC**
