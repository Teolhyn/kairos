//! # Kairos RFQ
//!
//! Off-chain negotiation, on-chain settlement. A taker asks the relay for a
//! price; a market maker answers with a [`Quote`](kairos_shared::types::Quote)
//! and signs a Soroban authorization entry for `execute(quote)`. The taker
//! adds its own signature and submits. Both parties authorize the same
//! transaction, so there are no deposits, no key registry and no way for the
//! taker to alter the terms.
//!
//! Quotes can have up to [`MAX_LEGS`](helpers::validation::MAX_LEGS) legs
//! (strangles, ladders) that settle atomically, and the premium can be paid
//! in USDC or in an underlying (covered-call vaults earn premium in kind).
#![no_std]

mod contract;
mod errors;
mod events;
mod helpers;
mod storage;

#[cfg(test)]
mod test;

pub use contract::{Rfq, RfqClient};
pub use errors::Error;
pub use storage::RfqStats;
