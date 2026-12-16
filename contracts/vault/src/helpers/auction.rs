//! The round's Dutch auction: pricing, guard state, and writing the options
//! sold straight to the buyer.
use kairos_shared::{
    interfaces::{OptionsCoreClient, PriceOracleClient},
    math::{self, Rounding},
    pricing::{self, WAD},
    types::OptionKind,
    BPS, SCALE,
};
use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    panic_with_error, vec, Address, Env, IntoVal, Symbol,
};

use crate::{
    errors::Error,
    helpers::guards,
    types::{Guard, Round, VaultConfig, VaultParams},
};

fn overflow(env: &Env) -> ! {
    panic_with_error!(env, Error::MathOverflow)
}

/// Collateral behind one option: one unit of the underlying for a call, the
/// strike in USDC for a put.
pub fn collateral_per_option(kind: OptionKind, strike: i128) -> i128 {
    match kind {
        OptionKind::Call => SCALE,
        _ => strike,
    }
}

/// A price path: start and floor rates, and the value they came from.
pub struct Pricing {
    pub start_rate: i128,
    pub floor_rate: i128,
    /// Option value per option, in the vault asset.
    pub value: i128,
    /// Annualized volatility (bps) used, before the smile.
    pub vol_bps: u32,
}

/// Annualized volatility (bps) for pricing: realized volatility of the
/// oracle's recent records, scaled by `vol_mult_bps` and clamped.
fn volatility(env: &Env, cfg: &VaultConfig, p: &VaultParams, core: &OptionsCoreClient) -> u32 {
    let unavailable = || -> ! { panic_with_error!(env, Error::VolUnavailable) };
    let src = core.underlyings().iter().find(|u| u.symbol == cfg.underlying).unwrap_or_else(|| unavailable());
    let oracle = PriceOracleClient::new(env, &src.oracle);
    let records = match oracle.try_prices(&src.oracle_asset, &p.vol_records) {
        Ok(Ok(Some(r))) => r,
        _ => unavailable(),
    };
    let (realized, samples) =
        pricing::realized_vol_bps(records.iter().map(|d| (d.timestamp, d.price))).unwrap_or_else(|| unavailable());
    if samples < p.min_vol_samples {
        unavailable();
    }
    let scaled = (realized as u64 * p.vol_mult_bps as u64 / BPS as u64).min(u32::MAX as u64) as u32;
    scaled.clamp(p.min_vol_bps, p.max_vol_bps)
}

/// Prices an auction on `strike`/`expiry` at `spot`: values the option with
/// Black-Scholes on measured volatility (and the smile), then runs from
/// `start_mult` to `floor_mult` of that value.
pub fn pricing(
    env: &Env,
    cfg: &VaultConfig,
    p: &VaultParams,
    core: &OptionsCoreClient,
    strike: i128,
    expiry: u64,
    spot: i128,
) -> Pricing {
    let vol_bps = volatility(env, cfg, p, core);
    let tte = expiry.saturating_sub(env.ledger().timestamp());
    let smiled = pricing::smile_vol_bps(vol_bps, spot, strike).unwrap_or_else(|| overflow(env));
    let call = cfg.kind == OptionKind::Call;
    let rate_wad = pricing::option_rate(call, spot, strike, tte, smiled).unwrap_or_else(|| overflow(env));
    let scaled = |mult: u32| {
        // A rate that rounds to zero would give the options away.
        math::mul_div(rate_wad, mult as i128, BPS * (WAD / SCALE), Rounding::Down).unwrap_or_else(|| overflow(env)).max(1)
    };
    let value = math::mul_div(collateral_per_option(cfg.kind, strike), rate_wad, WAD, Rounding::Down)
        .unwrap_or_else(|| overflow(env));
    Pricing { start_rate: scaled(p.start_mult_bps), floor_rate: scaled(p.floor_mult_bps), value, vol_bps }
}

/// Price per option (vault asset) at `now`, rounded up in the vault's favour.
pub fn price(env: &Env, cfg: &VaultConfig, p: &VaultParams, r: &Round, now: u64) -> i128 {
    let elapsed = now.saturating_sub(r.auction_start);
    let rate = math::auction_rate_at(r.start_rate, r.floor_rate, p.auction_secs, elapsed)
        .unwrap_or_else(|| overflow(env));
    math::mul_div(collateral_per_option(cfg.kind, r.strike), rate, SCALE, Rounding::Up)
        .unwrap_or_else(|| overflow(env))
        .max(1)
}

/// Smallest buy accepted, unless it takes everything left.
pub fn min_fill(env: &Env, p: &VaultParams, r: &Round) -> i128 {
    math::mul_div(r.size, p.min_fill_bps as i128, math::BPS, Rounding::Up).unwrap_or_else(|| overflow(env))
}

/// Whether the round is selling now, given the oracle spot (`None` if stale).
pub fn guard(env: &Env, cfg: &VaultConfig, p: &VaultParams, r: &Round, spot: Option<i128>) -> Guard {
    let now = env.ledger().timestamp();
    if r.sold >= r.size {
        return Guard::SoldOut;
    }
    if r.expiry.saturating_sub(now) < p.min_expiry_secs {
        return Guard::Closed;
    }
    let Some(spot) = spot else { return Guard::Stale };
    if !guards::is_otm(cfg.kind, r.strike, spot, p.min_otm_bps) {
        return Guard::NotOtm;
    }
    if !guards::spot_unmoved(spot, r.spot_ref, p.max_spot_move_bps) {
        return Guard::SpotMoved;
    }
    Guard::Open
}

/// Writes `amount` options against the vault's assets with the longs minted
/// to `buyer`. Returns the collateral locked.
///
/// The vault calls the core directly, so its own `require_auth` there is
/// implicit. The core's pull of the collateral is one level deeper, so the
/// vault pre-authorizes exactly that transfer. Nothing may sit between the
/// pre-authorization and the write.
pub fn write(env: &Env, cfg: &VaultConfig, core: &OptionsCoreClient, series_id: u32, amount: i128, buyer: &Address) -> i128 {
    let vault = env.current_contract_address();
    let collateral = core.collateral_required(&series_id, &amount);
    env.authorize_as_current_contract(vec![
        env,
        InvokerContractAuthEntry::Contract(SubContractInvocation {
            context: ContractContext {
                contract: cfg.asset.clone(),
                fn_name: Symbol::new(env, "transfer"),
                args: (vault.clone(), cfg.core.clone(), collateral).into_val(env),
            },
            sub_invocations: vec![env],
        }),
    ]);
    core.write(&vault, &series_id, &amount, buyer)
}
