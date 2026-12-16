//! The round's Dutch auction: pricing, guard state, and writing the options
//! sold straight to the buyer.
use kairos_shared::{
    interfaces::OptionsCoreClient,
    math::{self, Rounding},
    types::OptionKind,
    SCALE,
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

/// Start and floor rates for an auction beginning `tte` seconds before expiry.
pub fn rates(env: &Env, p: &VaultParams, tte: u64) -> (i128, i128) {
    let start = math::auction_rate(p.start_premium_bps, tte).unwrap_or_else(|| overflow(env));
    let floor = math::auction_rate(p.floor_premium_bps, tte).unwrap_or_else(|| overflow(env));
    // A floor that rounds to zero would give the options away.
    (start.max(1), floor.max(1))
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
