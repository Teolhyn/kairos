//! # Kairos option vault
//!
//! A pooled, rules-based option seller. Depositors' assets are the
//! collateral; each round the keeper picks an out-of-the-money strike and a
//! market maker's RFQ bid, and the vault writes and sells the options in one
//! transaction. The premium is the yield.
//!
//! - **Covered call** (asset = the underlying): earns premium in the
//!   underlying; gives up upside above the strike.
//! - **Cash-secured put** (asset = USDC): earns premium in USDC; buys the dip
//!   below the strike (pays out the difference).
//!
//! Funds are only locked while a round is live. Between rounds deposits and
//! withdrawals are instant; during a round they queue and are processed when
//! the round settles, at that round's closing share price.
//!
//! Guards enforced on-chain, whatever the keeper does: strike must be at
//! least `min_otm_bps` out of the money against the oracle spot, expiry
//! inside `[min_expiry_secs, max_expiry_secs]`, and premium at least
//! `min_premium_bps` of collateral.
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
pub use types::{EpochResult, Round, UserPosition, VaultInfo, VaultParams};
