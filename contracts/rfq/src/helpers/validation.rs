//! Quote checks that need no token movement.
use kairos_shared::{interfaces::OptionsCoreClient, types::Quote};
use soroban_sdk::{panic_with_error, Address, Env};

use crate::{errors::Error, storage};

pub const MAX_LEGS: u32 = 4;
/// A quote may be valid for at most this long (seconds).
pub const MAX_QUOTE_LIFETIME: u64 = 3_600;

pub fn validate(env: &Env, core: &OptionsCoreClient, quote: &Quote, taker: &Address) {
    let now = env.ledger().timestamp();
    if now > quote.valid_until {
        panic_with_error!(env, Error::QuoteExpired);
    }
    if quote.valid_until > now + MAX_QUOTE_LIFETIME {
        panic_with_error!(env, Error::QuoteTooLong);
    }
    if storage::is_used(env, &quote.maker, quote.id) {
        panic_with_error!(env, Error::QuoteUsed);
    }
    if quote.taker.as_ref().is_some_and(|t| t != taker) {
        panic_with_error!(env, Error::WrongTaker);
    }
    if quote.legs.is_empty() || quote.legs.len() > MAX_LEGS {
        panic_with_error!(env, Error::InvalidLegs);
    }
    if !storage::premium_tokens(env).contains(&quote.premium_token) {
        panic_with_error!(env, Error::TokenNotAllowed);
    }
    if core.is_paused() {
        panic_with_error!(env, Error::Paused);
    }
    for leg in quote.legs.iter() {
        if leg.amount <= 0 {
            panic_with_error!(env, Error::InvalidAmount);
        }
        // `core.write` already refuses expired series; transfers do not.
        if !leg.open && now >= core.get_series(&leg.series_id).expiry {
            panic_with_error!(env, Error::Expired);
        }
    }
}
