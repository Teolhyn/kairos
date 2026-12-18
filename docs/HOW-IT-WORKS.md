# How Kairos works

Kairos is an options venue on Stellar. Smart contracts hold every option and every unit of collateral. Prices for settlement come from an oracle, not from Kairos.

## The instrument

Each option is a **series**: an underlying (XLM, BTC, ETH, SOL or XRP), a kind, a strike and an expiry. All series are **European**, which means they can only be exercised at expiry. They are **cash-settled** and **fully collateralized**.

| Kind | Pays at expiry (per option) | Writer locks | Paid in |
|---|---|---|---|
| Call | `max(S − K, 0) / S` units of the underlying, worth `max(S − K, 0)` USD | 1 unit of the underlying | underlying |
| Put | `max(K − S, 0)` USDC | `K` USDC | USDC |
| Call spread `K1/K2` | `min(max(S − K1, 0), K2 − K1)` USDC | `K2 − K1` USDC | USDC |
| Put spread `K1/K2` | `min(max(K2 − S, 0), K2 − K1)` USDC | `K2 − K1` USDC | USDC |

`S` is the oracle price at expiry, `K` is the strike, and amounts use 7 decimals. One option covers one unit of the underlying, and you can trade fractions of one.

Writers lock the maximum the option can ever pay out. That means **nobody can be liquidated**, there are no margin calls, and nobody can socialize losses. Each long is backed by collateral that is already sitting in the contract.

## Lifecycle

1. **Listing.** The keeper lists strike ladders: two daily expiries and the next Friday, all at 08:00 UTC, with strikes about 5% apart around spot.
2. **Writing.** Writing an option locks the writer's collateral. It mints a *long* to whoever buys and a *short* to the writer. You can write and sell in a single transaction (`sell_to_open`), and you can buy back and close an option before expiry to unlock collateral.
3. **Trading.** You can trade on the order book or through RFQ (see below). Longs are freely transferable.
4. **Settlement.** After expiry, anyone can call `settle_series`. The core reads the price that the series' oracle recorded for the expiry's 5-minute bucket and fixes it forever. The oracle is recorded when the series is listed, and expiries must sit on a bucket boundary, so the settlement price cannot be known while the series still trades.
5. **Payout.** Holders call `redeem` to receive the intrinsic value minus the 0.10% settlement fee. Writers call `settle_short` to get back their collateral minus whatever the longs are owed.

## Two ways to trade

### Order book

The venue has one fully on-chain limit order book per series, with **price-time priority**.

- Buy orders escrow USDC. Sell orders escrow longs.
- `sell_to_open` writes new options and lists them for sale.
- Orders can be good-till-cancelled, immediate-or-cancel, or post-only.
- Self-trades cancel the resting order instead of filling.
- One transaction touches at most 16 resting orders, so gas stays predictable.
- A resting order must be worth at least 0.1 USDC of premium (admin-set `min_notional`). Smaller orders can still take liquidity but cannot rest. A resting order that partial fills leave below the minimum is refunded, so dust cannot clog the book.
- Makers pay nothing. Takers pay 0.30% of the premium.

### RFQ (request for quote)

RFQ suits larger or multi-leg trades: strangles, ladders, or anything the book is too thin for.

1. You ask the relay for a price.
2. A market maker answers with a firm quote. It is valid for 45 seconds.
3. Your wallet simulates the fill. The maker signs a Soroban authorization for **exactly that quote**, and you sign and submit the transaction.

Both parties authorize the same atomic transaction. As a result, no deposits are needed, there is no key registry, the taker cannot change the terms, and the maker cannot back out once it has signed. Each quote has a nonce and fills at most once. Up to 4 legs settle together.

## Vaults

A vault pools deposits and sells options with them every round, in an on-chain Dutch auction. The vault values the option itself, with Black-Scholes on the oracle price and the volatility it measures from the oracle's recent history, and auctions it from 1.3× that value down to 0.6×. Anyone can buy any part of what is left at the price of the moment. There is no keeper and no market maker in the loop: anyone can start a round, buy, re-price a paused auction or settle. The full explanation is in [Where the yield comes from](#yield).

## Directional products

Spreads are first-class series, so a view on direction becomes one simple position:

- **Bull call spread:** profits if the underlying rises past `K1`. The gain is capped at `K2 − K1`.
- **Bear put spread:** profits if the underlying falls below `K2`. The gain is capped at `K2 − K1`.

The most you can lose is the premium you paid, and the most you can make is known up front. Everything settles in USDC, and nothing can be liquidated on the way.

## Contracts

| Contract | Role |
|---|---|
| `options-core` | Series registry, long/short ledger, collateral, oracle settlement, fee schedule |
| `orderbook` | Central limit order book |
| `rfq` | Atomic settlement of signed quotes |
| `vault` | Option-selling vault with its own Dutch auction (one instance per strategy) |
| `mock-oracle` | SEP-40 oracle for tests (testnet uses Reflector) |

Every contract is split the same way: `contract.rs` holds thin entrypoints, `helpers/` holds the logic, and `storage.rs`, `events.rs` and `errors.rs` hold storage access, events and errors. The contracts depend on a shared crate for types, interfaces and fixed-point math, and that math is mirrored in TypeScript so the UI shows the exact numbers the chain will compute.
