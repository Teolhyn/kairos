//! A minimal SEP-40 oracle with the same interface and asset encoding as
//! Reflector. Prices are pushed by an admin (the keeper) and stored per
//! resolution bucket so `price(asset, ts)` behaves like Reflector's history.
#![no_std]

mod contract;
mod errors;
mod events;
mod storage;

#[cfg(test)]
mod test;

pub use contract::{MockOracle, MockOracleClient};
pub use errors::Error;
