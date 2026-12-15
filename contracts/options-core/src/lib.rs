//! # Kairos options core
//!
//! The clearing house every venue contract settles through. It
//!
//! - lists option series (calls, puts, call spreads, put spreads),
//! - takes the writer's full collateral and mints a long to the buyer and a
//!   short to the writer, so a long is always fully backed and nobody can be
//!   liquidated,
//! - fixes the settlement price from a SEP-40 oracle (Reflector) at expiry,
//! - pays longs their intrinsic value (minus the settlement fee) and returns
//!   the rest of the collateral to writers.
//!
//! Layers: [`contract`] holds thin entrypoints, [`helpers`] the logic,
//! [`storage`] typed state access, [`events`] and [`errors`] the outward API.
#![no_std]

mod contract;
mod errors;
mod events;
mod helpers;
mod storage;
mod types;

#[cfg(test)]
mod test;

pub use contract::{OptionsCore, OptionsCoreClient};
pub use errors::Error;
pub use types::{Position, PriceSource, SeriesSpec, SeriesTotals, UnderlyingConfig};
