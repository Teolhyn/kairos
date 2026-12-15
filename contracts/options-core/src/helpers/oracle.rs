//! SEP-40 (Reflector) price reads, normalized to 7-decimal USDC.
use kairos_shared::{interfaces::PriceOracleClient, math, types::Series};
use soroban_sdk::{panic_with_error, Env, Symbol};

use crate::{
    errors::Error,
    storage,
    types::{PriceSource, UnderlyingConfig},
};

pub fn config(env: &Env, symbol: &Symbol) -> UnderlyingConfig {
    storage::underlying(env, symbol).unwrap_or_else(|| panic_with_error!(env, Error::UnderlyingNotFound))
}

/// The oracle a series settles against: the one recorded at listing, or the
/// underlying's current one for series listed before sources were recorded.
pub fn source(env: &Env, s: &Series) -> PriceSource {
    storage::price_source(env, s.id).unwrap_or_else(|| {
        let cfg = config(env, &s.underlying);
        PriceSource { oracle: cfg.oracle, oracle_asset: cfg.oracle_asset }
    })
}

/// The oracle's resolution in seconds (at least 1).
pub fn resolution(oracle: &PriceOracleClient) -> u64 {
    (oracle.resolution() as u64).max(1)
}

fn normalize(env: &Env, oracle: &PriceOracleClient, raw: i128) -> i128 {
    math::normalize_price(raw, oracle.decimals()).unwrap_or_else(|| panic_with_error!(env, Error::PriceUnavailable))
}

/// Latest price, rejected when older than the underlying's `max_price_age`.
pub fn spot(env: &Env, cfg: &UnderlyingConfig) -> i128 {
    let oracle = PriceOracleClient::new(env, &cfg.oracle);
    let data = oracle
        .lastprice(&cfg.oracle_asset)
        .unwrap_or_else(|| panic_with_error!(env, Error::PriceUnavailable));
    if env.ledger().timestamp().saturating_sub(data.timestamp) > cfg.max_price_age {
        panic_with_error!(env, Error::StalePrice);
    }
    normalize(env, &oracle, data.price)
}

/// Price recorded for the oracle bucket that contains `timestamp`.
///
/// Reflector stamps records at `floor(t / resolution) * resolution`, so the
/// expiry is floored the same way to look up the exact record.
pub fn price_at(env: &Env, src: &PriceSource, timestamp: u64) -> i128 {
    try_price_at(env, src, timestamp).unwrap_or_else(|| panic_with_error!(env, Error::PriceUnavailable))
}

/// Like [`price_at`], but `None` when the oracle has no usable record or
/// the call fails.
pub fn try_price_at(env: &Env, src: &PriceSource, timestamp: u64) -> Option<i128> {
    let oracle = PriceOracleClient::new(env, &src.oracle);
    let res = (oracle.try_resolution().ok()?.ok()? as u64).max(1);
    let bucket = timestamp - timestamp % res;
    let data = oracle.try_price(&src.oracle_asset, &bucket).ok()?.ok()??;
    let decimals = oracle.try_decimals().ok()?.ok()?;
    math::normalize_price(data.price, decimals)
}
