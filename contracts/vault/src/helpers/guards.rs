//! On-chain guards. Anyone may start, buy from or re-price a round; these
//! bound what they can do.
use kairos_shared::{
    math::{BPS, DAY_SECS},
    types::{OptionKind, Series},
};
use soroban_sdk::{panic_with_error, Env};

use crate::{
    errors::Error,
    helpers::auction,
    types::{VaultConfig, VaultParams},
};

/// Longest auction the admin may configure.
pub const MAX_AUCTION_SECS: u64 = DAY_SECS;
/// Widest spot-move guard the admin may configure (bps).
pub const MAX_SPOT_MOVE_BPS: u32 = 2_000;
/// Highest auction start the admin may configure: 3x the option's value.
pub const MAX_START_MULT_BPS: u32 = 30_000;
/// Range of the realized-volatility multiplier (bps).
pub const VOL_MULT_BPS: (u32, u32) = (5_000, 30_000);
/// Highest volatility the admin may allow (500% annualized, in bps).
pub const MAX_VOL_BPS: u32 = 50_000;
/// Most oracle records read at once (Reflector's limit).
pub const MAX_VOL_RECORDS: u32 = 20;
/// Least a round's option may be worth at the start, in bps of its collateral
/// (0.01%: about 3.7% a year from daily rounds). Below it the strike is so far
/// out of the money that the round would pay depositors nothing.
pub const MIN_VALUE_BPS: i128 = 1;

/// Whether `strike` is at least `otm_bps` out of the money at `spot`.
pub fn is_otm(kind: OptionKind, strike: i128, spot: i128, otm_bps: u32) -> bool {
    let otm = otm_bps as i128;
    match kind {
        // strike >= spot * (1 + otm)
        OptionKind::Call => strike * BPS >= spot * (BPS + otm),
        // strike <= spot * (1 - otm)
        _ => strike * BPS <= spot * (BPS - otm),
    }
}

/// Whether `strike` is at most `otm_bps` out of the money at `spot`.
fn within(kind: OptionKind, strike: i128, spot: i128, otm_bps: u32) -> bool {
    let otm = otm_bps as i128;
    match kind {
        OptionKind::Call => strike * BPS <= spot * (BPS + otm),
        _ => strike * BPS >= spot * (BPS - otm),
    }
}

/// Whether spot is still within `max_move_bps` of `spot_ref`.
pub fn spot_unmoved(spot: i128, spot_ref: i128, max_move_bps: u32) -> bool {
    (spot - spot_ref).abs() * BPS <= spot_ref * max_move_bps as i128
}

/// A round's series: it must match the vault, sit inside the OTM band and
/// leave room for the whole auction before the sale cutoff.
pub fn check_series(env: &Env, cfg: &VaultConfig, p: &VaultParams, s: &Series, spot: i128) {
    if s.underlying != cfg.underlying || s.kind != cfg.kind || s.collateral_token != cfg.asset {
        panic_with_error!(env, Error::WrongSeries);
    }
    let tte = s.expiry.saturating_sub(env.ledger().timestamp());
    if tte < p.min_expiry_secs + p.auction_secs || tte > p.max_expiry_secs {
        panic_with_error!(env, Error::ExpiryOutOfRange);
    }
    if !is_otm(cfg.kind, s.strike, spot, p.min_otm_bps) || !within(cfg.kind, s.strike, spot, p.max_otm_bps) {
        panic_with_error!(env, Error::NotOutOfTheMoney);
    }
}

/// A round must sell an option worth at least `MIN_VALUE_BPS` of its collateral.
pub fn check_value(env: &Env, kind: OptionKind, strike: i128, value: i128) {
    let collateral = auction::collateral_per_option(kind, strike);
    if value.saturating_mul(BPS) < collateral.saturating_mul(MIN_VALUE_BPS) {
        panic_with_error!(env, Error::ValueTooLow);
    }
}

pub fn check_params(env: &Env, kind: OptionKind, p: &VaultParams) {
    let valid_kind = matches!(kind, OptionKind::Call | OptionKind::Put);
    let valid = valid_kind
        && p.min_otm_bps < p.max_otm_bps
        && (p.max_otm_bps as i128) < BPS
        && p.min_expiry_secs <= p.max_expiry_secs
        && p.floor_mult_bps > 0
        && p.floor_mult_bps <= p.start_mult_bps
        && p.start_mult_bps <= MAX_START_MULT_BPS
        && p.vol_mult_bps >= VOL_MULT_BPS.0
        && p.vol_mult_bps <= VOL_MULT_BPS.1
        && p.min_vol_bps > 0
        && p.min_vol_bps <= p.max_vol_bps
        && p.max_vol_bps <= MAX_VOL_BPS
        && p.vol_records >= 2
        && p.vol_records <= MAX_VOL_RECORDS
        && p.min_vol_samples >= 1
        && p.min_vol_samples < p.vol_records
        && p.auction_secs > 0
        && p.auction_secs <= MAX_AUCTION_SECS
        && p.max_spot_move_bps > 0
        && p.max_spot_move_bps <= MAX_SPOT_MOVE_BPS
        && (p.min_fill_bps as i128) <= BPS
        && p.deposit_cap > 0;
    if !valid {
        panic_with_error!(env, Error::InvalidParams);
    }
}
