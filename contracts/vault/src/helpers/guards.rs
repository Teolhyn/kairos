//! On-chain risk guards for a round. The keeper chooses; these bound the choice.
use kairos_shared::{
    math::BPS,
    types::{Leg, OptionKind, Quote, Series},
};
use soroban_sdk::{panic_with_error, Address, Env};

use crate::{
    errors::Error,
    types::{VaultConfig, VaultParams},
};

/// Series must match the vault, expire within the window and be OTM enough.
pub fn check_series(env: &Env, cfg: &VaultConfig, p: &VaultParams, s: &Series, spot: i128) {
    if s.underlying != cfg.underlying || s.kind != cfg.kind || s.collateral_token != cfg.asset {
        panic_with_error!(env, Error::WrongSeries);
    }
    let now = env.ledger().timestamp();
    let tte = s.expiry.saturating_sub(now);
    if tte < p.min_expiry_secs || tte > p.max_expiry_secs {
        panic_with_error!(env, Error::ExpiryOutOfRange);
    }
    let otm = p.min_otm_bps as i128;
    let ok = match cfg.kind {
        // strike >= spot * (1 + otm)
        OptionKind::Call => s.strike * BPS >= spot * (BPS + otm),
        // strike <= spot * (1 - otm)
        _ => s.strike * BPS <= spot * (BPS - otm),
    };
    if !ok {
        panic_with_error!(env, Error::NotOutOfTheMoney);
    }
}

/// The quote must buy exactly the round's options from the vault, pay the
/// premium in the vault's asset, and pay at least the minimum.
/// Returns the gross premium.
#[allow(clippy::too_many_arguments)]
pub fn check_quote(
    env: &Env,
    cfg: &VaultConfig,
    p: &VaultParams,
    q: &Quote,
    vault: &Address,
    series_id: u32,
    amount: i128,
    collateral: i128,
) -> i128 {
    let expected = Leg { series_id, amount, taker_buys: false, open: true };
    let single_leg = q.legs.len() == 1 && q.legs.get(0) == Some(expected);
    let taker_ok = q.taker.as_ref().is_none_or(|t| t == vault);
    if !single_leg || !taker_ok || q.premium_token != cfg.asset || q.premium >= 0 {
        panic_with_error!(env, Error::InvalidQuote);
    }
    let gross = -q.premium;
    if gross * BPS < collateral * p.min_premium_bps as i128 {
        panic_with_error!(env, Error::PremiumTooLow);
    }
    gross
}

pub fn check_params(env: &Env, kind: OptionKind, p: &VaultParams) {
    let valid_kind = matches!(kind, OptionKind::Call | OptionKind::Put);
    if !valid_kind || p.min_otm_bps >= BPS as u32 || p.min_expiry_secs > p.max_expiry_secs || p.deposit_cap <= 0 {
        panic_with_error!(env, Error::InvalidParams);
    }
}
