//! Cross-contract interfaces.
//!
//! Each trait mirrors the subset of a contract's public API that other
//! contracts call. `#[contractclient]` generates a typed client from it, so
//! callers never depend on the callee's wasm.
#![allow(dead_code)]

use soroban_sdk::{contractclient, Address, Env, Symbol, Vec};

use crate::types::{Asset, FeeConfig, PriceData, Quote, Series, Settlement, UnderlyingInfo};

/// The subset of the options core used by the order book, RFQ and vaults.
#[contractclient(name = "OptionsCoreClient")]
pub trait OptionsCoreInterface {
    fn get_series(env: Env, series_id: u32) -> Series;
    fn fees(env: Env) -> FeeConfig;
    fn usdc(env: Env) -> Address;
    fn is_paused(env: Env) -> bool;
    fn spot(env: Env, underlying: Symbol) -> i128;
    fn underlyings(env: Env) -> Vec<UnderlyingInfo>;
    fn settlement(env: Env, series_id: u32) -> Option<Settlement>;
    fn long_balance(env: Env, series_id: u32, holder: Address) -> i128;
    fn short_balance(env: Env, series_id: u32, writer: Address) -> i128;
    fn collateral_required(env: Env, series_id: u32, amount: i128) -> i128;
    fn write(env: Env, writer: Address, series_id: u32, amount: i128, long_to: Address) -> i128;
    fn transfer(env: Env, from: Address, to: Address, series_id: u32, amount: i128);
    fn settle_series(env: Env, series_id: u32) -> Settlement;
    fn settle_short(env: Env, writer: Address, series_id: u32) -> i128;
}

/// The subset of the RFQ contract used by vaults.
#[contractclient(name = "RfqClient")]
pub trait RfqInterface {
    fn execute(env: Env, quote: Quote, taker: Address) -> i128;
}

/// SEP-40 price oracle (as implemented by Reflector).
#[contractclient(name = "PriceOracleClient")]
pub trait PriceOracleInterface {
    fn decimals(env: Env) -> u32;
    fn resolution(env: Env) -> u32;
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
    fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData>;
    /// The last `records` records, most recent first (Reflector skips gaps).
    fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>>;
    fn assets(env: Env) -> Vec<Asset>;
}
