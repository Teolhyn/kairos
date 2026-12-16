//! Kairos shared library.
//!
//! Everything more than one contract needs lives here, so contracts depend on
//! plain Rust instead of each other's wasm:
//!
//! - [`types`]: on-chain data types that cross contract boundaries.
//! - [`interfaces`]: `#[contractclient]` traits for the core, RFQ and SEP-40 oracles.
//! - [`math`]: fixed-point helpers and option payoff / collateral formulas.
//! - [`pricing`]: fixed-point Black-Scholes and realized volatility.
//! - [`ttl`]: storage TTL constants shared by every contract.
#![no_std]

pub mod interfaces;
pub mod math;
pub mod pricing;
pub mod ttl;
pub mod types;

pub use math::{BPS, SCALE};
