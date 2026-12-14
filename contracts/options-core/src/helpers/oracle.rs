//! SEP-40 (Reflector) price reads, normalized to 7-decimal USDC.
use kairos_shared::{interfaces::PriceOracleClient, math};
use soroban_sdk::{panic_with_error, Env, Symbol};

use crate::{errors::Error, storage, types::UnderlyingConfig};

pub fn config(env: &Env, symbol: &Symbol) -> UnderlyingConfig {
    storage::underlying(env, symbol).unwrap_or_else(|| panic_with_error!(env, Error::UnderlyingNotFound))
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
pub fn price_at(env: &Env, cfg: &UnderlyingConfig, timestamp: u64) -> i128 {
    let oracle = PriceOracleClient::new(env, &cfg.oracle);
    let res = (oracle.resolution() as u64).max(1);
    let bucket = timestamp - timestamp % res;
    let data = oracle
        .price(&cfg.oracle_asset, &bucket)
        .unwrap_or_else(|| panic_with_error!(env, Error::PriceUnavailable));
    normalize(env, &oracle, data.price)
}
