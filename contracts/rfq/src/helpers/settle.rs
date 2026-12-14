//! Moves options and premium for a validated quote.
use kairos_shared::{interfaces::OptionsCoreClient, math, types::Quote};
use soroban_sdk::{panic_with_error, token, Address, Env};

use crate::errors::Error;

/// Delivers every leg: the seller writes new options straight to the buyer
/// (`open`) or transfers longs it holds.
pub fn deliver_legs(core: &OptionsCoreClient, quote: &Quote, taker: &Address) {
    for leg in quote.legs.iter() {
        let (seller, buyer) = if leg.taker_buys { (&quote.maker, taker) } else { (taker, &quote.maker) };
        if leg.open {
            core.write(seller, &leg.series_id, &leg.amount, buyer);
        } else {
            core.transfer(seller, buyer, &leg.series_id, &leg.amount);
        }
    }
}

/// Settles the net premium and the taker fee. Returns the fee.
///
/// The taker always bears the fee: added to what it pays, or deducted from
/// what it receives.
pub fn pay_premium(env: &Env, quote: &Quote, taker: &Address, taker_bps: u32, treasury: &Address) -> i128 {
    if quote.premium == 0 {
        return 0;
    }
    let tok = token::TokenClient::new(env, &quote.premium_token);
    let gross = quote.premium.checked_abs().unwrap_or_else(|| panic_with_error!(env, Error::MathOverflow));
    let fee = math::fee(gross, taker_bps)
        .unwrap_or_else(|| panic_with_error!(env, Error::MathOverflow))
        .min(gross);
    let payer = if quote.premium > 0 { taker } else { &quote.maker };
    let payee = if quote.premium > 0 { &quote.maker } else { taker };
    let to_payee = if quote.premium > 0 { gross } else { gross - fee };
    if to_payee > 0 {
        tok.transfer(payer, payee, &to_payee);
    }
    if fee > 0 {
        tok.transfer(payer, treasury, &fee);
    }
    fee
}
