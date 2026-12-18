//! # Kairos option vault
//!
//! A pooled, rules-based option seller. Depositors' assets are the
//! collateral. Each round the vault sells out-of-the-money options in an
//! on-chain Dutch auction: the price per option starts high and falls
//! linearly to a floor, and anyone may buy any part of what is left at the
//! price of the moment. Options are written against the vault's assets as
//! they sell and minted straight to the buyer. The premium is the yield.
//!
//! - **Covered call** (asset = the underlying): earns premium in the
//!   underlying; gives up upside above the strike.
//! - **Cash-secured put** (asset = USDC): earns premium in USDC; buys the dip
//!   below the strike (pays out the difference).
//!
//! There is no keeper. Anyone may start a round (`start_round`), buy
//! (`buy`), re-price a stalled auction (`reprice`) and settle (`settle_round`).
//! What they can do is bounded on-chain:
//!
//! - the strike must sit between `min_otm_bps` and `max_otm_bps` out of the
//!   money against the oracle spot at the start, and still be at least
//!   `min_otm_bps` out of the money at every fill;
//! - expiry must fall inside the allowed window, and nothing sells in the
//!   last `min_expiry_secs` before it;
//! - fills revert once spot has moved more than `max_spot_move_bps` since
//!   the price was set; `reprice` then restarts the auction from the top;
//! - the price never goes below the floor, `floor_mult_bps` of the option's
//!   value, and a round starts only on an option worth at least 0.01% of its
//!   collateral.
//!
//! The value comes from the chain alone: Black-Scholes on the oracle spot,
//! the strike and the time left, with volatility measured from the oracle's
//! last `vol_records` records (scaled by `vol_mult_bps`, clamped to
//! `min_vol_bps..=max_vol_bps`, then the demo maker's smile). The auction runs
//! from `start_mult_bps` of that value down to `floor_mult_bps`.
//!
//! Funds are only locked while options are outstanding. Between rounds
//! deposits and withdrawals are instant; during a round they queue and are
//! processed when the round settles, at that round's closing share price.
#![no_std]

mod contract;
mod errors;
mod events;
mod helpers;
mod storage;
mod types;

#[cfg(test)]
mod test;

pub use contract::{OptionVault, OptionVaultClient};
pub use errors::Error;
pub use types::{Auction, EpochResult, Guard, Round, UserPosition, VaultInfo, VaultParams};
