# Where the yield comes from

Vault yield is **option premium**: money that other traders pay for protection or for leveraged upside. The vault is the seller. It earns the premium up front, and in exchange it takes on an obligation that sometimes costs it money.

Nothing is printed, borrowed or incentivized, and there are no token emissions. If nobody paid for options, there would be no yield.

## A round, step by step

Here is one round of the **XLM Covered Call** vault:

1. **You deposit XLM.** Between rounds, shares are minted right away at the current share price. During a round, your deposit waits and joins at the next round's price.
2. **The keeper opens a round.** It picks a call that is at least 3% out of the money, with the soonest eligible expiry. It then takes a market maker's RFQ bid for it.
3. **The vault writes and sells in one transaction.** All of the vault's XLM goes into the core as collateral. The maker pays the premium **in XLM**, straight into the vault. The protocol keeps a 10% performance fee on that premium.
4. **At expiry, the round settles.** Anyone can trigger this.
   - XLM finishes **below the strike**: the calls expire worthless. The vault gets all of its XLM back and **keeps the premium**.
   - XLM finishes **above the strike**: the vault pays the holders `(S − K)/S` XLM per option. Its upside above the strike is capped, but it still keeps the premium.
5. **Queued withdrawals and deposits are processed** at the closing share price, and the next round can open.

## Worked example

Take a deposit of **10,000 XLM** with spot at **$0.1200**. The vault sells 10,000 weekly calls struck at **$0.1300** (8% out of the money) for **0.01 XLM each** (about $0.0012):

| | XLM |
|---|---|
| Premium received | 100.00 |
| RFQ taker fee (0.30%) | −0.30 |
| Performance fee (10%) | −9.97 |
| **Net premium** | **89.73** |

What you end up with at expiry:

| XLM at expiry | Paid to option holders | Vault ends with | In USD | vs. just holding XLM |
|---|---|---|---|---|
| $0.1100 (−8%) | 0 | 10,089.73 XLM | $1,109.87 | +$9.87 |
| $0.1300 (+8%) | 0 | 10,089.73 XLM | $1,311.66 | +$11.66 |
| $0.1600 (+33%) | 1,875.00 | 8,214.73 XLM | $1,314.36 | −$285.64 |

That is about **0.9% per week** on the XLM itself. It costs you any rally beyond the strike: in the third row the vault still gains in dollars, but less than simply holding would have.

**Cash-secured put vaults** mirror this. They hold USDC, sell puts below spot and earn premium in USDC. If the underlying falls below the strike, the vault effectively buys it at the strike, and that loss is offset by the premium.

## Why buyers pay

Option buyers are not losing a bet against the vault. They are paying for something they want:

- **Call buyers** want leveraged upside without risking more than the premium.
- **Put buyers** want insurance against a crash.

The premium is the price of that convexity. Over time, implied volatility has tended to be higher than the volatility that actually follows, which is known as the *volatility risk premium*. That gap is why systematic option selling has historically earned a positive return. It is not guaranteed in any given week.

## What can go wrong

- **A sharp rally (covered calls) or a crash (puts)** can cost more than many weeks of premium.
- **Smart contract risk.** The contracts are tested but have not been audited.
- **Oracle risk.** Settlement uses Reflector's price for the expiry's 5-minute bucket. If no record exists 24 hours after expiry, the admin may set the price by hand. This is the one place where you trust the admin.
- **Keeper risk.** The keeper chooses strikes and accepts quotes. It is bounded on-chain: the strike must be at least 3% out of the money against the oracle spot, expiry must fall within the allowed window, and the premium must meet a minimum. A bad keeper can therefore stall a vault or sell cheaply within those bounds, but it cannot take the vault's funds.

## Share accounting

- `total_assets` is the idle plus locked collateral that belongs to shareholders. It excludes queued deposits and withdrawals that have been reserved but not yet claimed.
- Price per share is `total_assets / total_shares`, and every conversion rounds in the vault's favour.
- Withdrawals and deposits queued during a round convert at a snapshot taken when the round ends, so a late deposit never shares that round's loss.
- Each round is recorded on-chain with its strike, settlement price, premium, loss, and opening and closing price per share. The UI computes realized APR from that history.
