# Where the yield comes from

Vault yield is **option premium**: money that other traders pay for protection or for leveraged upside. The vault is the seller. It earns the premium up front, and in exchange it takes on an obligation that sometimes costs it money.

Nothing is printed, borrowed or incentivized, and there are no token emissions. If nobody paid for options, there would be no yield.

## A round, step by step

Here is one round of the **XLM Covered Call** vault:

1. **You deposit XLM.** Between rounds, shares are minted right away at the current share price. During a round, your deposit waits and joins at the next round's price.
2. **A round starts.** Anyone may start it; normally the vault bot does, the moment the vault is idle. The series must be a call 3–15% out of the money against the oracle spot, inside the expiry window. The vault bot picks the soonest expiry and the strike closest to the money.
3. **The vault auctions the calls.** The price per option starts above fair value and falls in a straight line to a floor over an hour, then stays there until an hour before expiry. Anyone can buy any part of what is left, at the price of the moment: one buyer may take 40% early at a higher price and another the rest later at a lower one. Each buy writes the options against the vault's XLM and mints them to the buyer, who pays **in XLM** plus the 0.30% taker fee. The protocol keeps a 10% performance fee on the premium.
   - The floor and start scale with the square root of the days to expiry: a weekly option is worth more than a daily one.
   - Sales pause if the strike gets closer than 3% to spot, or if spot moves more than 1.5% since the auction priced. Anyone may then re-price, which restarts the auction from the top at the new spot.
   - On testnet the vault bot buys whatever is left at the floor after 10 minutes, so rounds always sell.
4. **At expiry, the round settles.** Anyone can trigger this.
   - XLM finishes **below the strike**: the calls expire worthless. The vault gets all of its XLM back and **keeps the premium**.
   - XLM finishes **above the strike**: the vault pays the holders `(S − K)/S` XLM per option. Its upside above the strike is capped, but it still keeps the premium.
5. **Queued withdrawals and deposits are processed** at the closing share price, and the next round can open.

## Worked example

Take a deposit of **10,000 XLM** with spot at **$0.1200**. The vault sells 10,000 weekly calls struck at **$0.1300** (8% out of the money) for **0.01 XLM each** (about $0.0012):

| | XLM |
|---|---|
| Premium received | 100.00 |
| Performance fee (10%) | −10.00 |
| **Net premium** | **90.00** |

The buyers pay the 0.30% taker fee on top, so it does not come out of the vault.

What you end up with at expiry:

| XLM at expiry | Paid to option holders | Vault ends with | In USD | vs. just holding XLM |
|---|---|---|---|---|
| $0.1100 (−8%) | 0 | 10,090.00 XLM | $1,109.90 | +$9.90 |
| $0.1300 (+8%) | 0 | 10,090.00 XLM | $1,311.70 | +$11.70 |
| $0.1600 (+33%) | 1,875.00 | 8,215.00 XLM | $1,314.40 | −$285.60 |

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
- **Thin auctions.** If nobody buys, the unsold part of the round earns nothing and its collateral sits idle until the round ends. Prices are set by whoever bids before the floor, so a quiet market sells near the floor.
- **No keeper risk.** No one chooses the buyer or the price. Whoever starts a round can only pick a series inside the on-chain band, and the auction's start, floor and guards are fixed parameters with hard caps in the contract.

## Share accounting

- `total_assets` is the idle plus locked collateral that belongs to shareholders. It excludes queued deposits and withdrawals that have been reserved but not yet claimed.
- Price per share is `total_assets / total_shares`, and every conversion rounds in the vault's favour.
- Withdrawals and deposits queued during a round convert at a snapshot taken when the round ends, so a late deposit never shares that round's loss.
- Each round is recorded on-chain with its strike, settlement price, premium, loss, and opening and closing price per share. The UI computes realized APR from that history.
