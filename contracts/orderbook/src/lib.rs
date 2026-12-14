//! # Kairos order book
//!
//! A fully on-chain central limit order book, one per option series and
//! side, with price-time priority. Premium is quoted in USDC per option.
//!
//! - Buy orders escrow USDC; sell orders escrow longs (held in the core under
//!   this contract's address). `sell_to_open` writes options and lists them
//!   in one signature.
//! - Takers pay the protocol taker fee on premium; makers pay nothing.
//! - Matching is bounded (`MAX_FILLS`) so every call has a predictable cost.
//!
//! Layers: [`contract`] entrypoints → [`helpers::engine`] (matching with
//! storage) → [`helpers::matching`] (pure price/size rules).
#![no_std]

mod contract;
mod errors;
mod events;
mod helpers;
mod storage;
mod types;

#[cfg(test)]
mod test;

pub use contract::{OrderBook, OrderBookClient};
pub use errors::Error;
pub use types::{BookEntry, Level, Order, PlaceResult, SeriesStats, TimeInForce, Top, VenueStats};
