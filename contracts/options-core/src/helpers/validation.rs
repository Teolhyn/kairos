//! Input validation.
use kairos_shared::{
    interfaces::PriceOracleClient,
    math,
    types::{FeeConfig, OptionKind, Series},
};
use soroban_sdk::{panic_with_error, token, Env};

use crate::{errors::Error, storage, types::UnderlyingConfig};

/// Hard caps no admin can exceed.
pub const MAX_TAKER_BPS: u32 = 100; // 1%
pub const MAX_SETTLEMENT_BPS: u32 = 50; // 0.5%
pub const MAX_VAULT_PERFORMANCE_BPS: u32 = 3_000; // 30%

/// Furthest expiry a series may have.
pub const MAX_EXPIRY_HORIZON: u64 = 366 * 24 * 3600;

pub fn require_positive(env: &Env, amount: i128) {
    if amount <= 0 {
        panic_with_error!(env, Error::InvalidAmount);
    }
}

pub fn validate_fees(env: &Env, f: &FeeConfig) {
    if f.taker_bps > MAX_TAKER_BPS
        || f.settlement_bps > MAX_SETTLEMENT_BPS
        || f.vault_performance_bps > MAX_VAULT_PERFORMANCE_BPS
    {
        panic_with_error!(env, Error::FeeTooHigh);
    }
}

/// `resolution` is the oracle's record spacing: the expiry must sit on a
/// record boundary, or the settlement record (stamped at the bucket start)
/// would be public while the series still trades.
pub fn validate_listing(env: &Env, kind: OptionKind, strike: i128, strike2: i128, expiry: u64, resolution: u64) {
    if !math::valid_strikes(kind, strike, strike2) {
        panic_with_error!(env, Error::InvalidStrikes);
    }
    let now = env.ledger().timestamp();
    if expiry <= now || expiry > now + MAX_EXPIRY_HORIZON || !expiry.is_multiple_of(resolution) {
        panic_with_error!(env, Error::InvalidExpiry);
    }
}

/// Collateral tokens must use 7 decimals (all amounts are 7-decimal fixed
/// point), the price-age limit must be positive and the oracle must answer
/// SEP-40 metadata calls.
pub fn validate_underlying(env: &Env, cfg: &UnderlyingConfig) {
    let token_ok = token::TokenClient::new(env, &cfg.token).try_decimals().is_ok_and(|d| d.is_ok_and(|d| d == 7));
    let oracle = PriceOracleClient::new(env, &cfg.oracle);
    let oracle_ok = oracle.try_decimals().is_ok_and(|d| d.is_ok()) && oracle.try_resolution().is_ok_and(|r| r.is_ok());
    if !token_ok || !oracle_ok || cfg.max_price_age == 0 {
        panic_with_error!(env, Error::InvalidUnderlying);
    }
}

pub fn load_series(env: &Env, id: u32) -> Series {
    storage::series(env, id).unwrap_or_else(|| panic_with_error!(env, Error::SeriesNotFound))
}

pub fn require_live(env: &Env, s: &Series) {
    if env.ledger().timestamp() >= s.expiry {
        panic_with_error!(env, Error::Expired);
    }
}

pub fn require_expired(env: &Env, s: &Series) {
    if env.ledger().timestamp() < s.expiry {
        panic_with_error!(env, Error::NotExpired);
    }
}
