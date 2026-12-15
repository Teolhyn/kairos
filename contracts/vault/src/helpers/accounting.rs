//! Share accounting. Conversions round down, in the pool's favour.
use kairos_shared::{
    math::{mul_div, Rounding},
    SCALE,
};
use soroban_sdk::{panic_with_error, Address, Env};

use crate::{
    errors::Error,
    storage::{self, State},
    types::Snapshot,
};

fn md(env: &Env, a: i128, b: i128, d: i128) -> i128 {
    mul_div(a, b, d, Rounding::Down).unwrap_or_else(|| panic_with_error!(env, Error::MathOverflow))
}

/// Shares minted for `assets` against a pool of `(assets, shares)`.
/// A pool without shares mints 1:1. A pool whose shares own nothing is
/// priced as if it held one stroop, so worthless shares keep at most a
/// stroop's worth of the newcomer's assets (minting 1:1 would hand them half).
/// Never fails, so a round can always settle.
pub fn to_shares(env: &Env, assets: i128, pool: &Snapshot) -> i128 {
    if pool.shares == 0 {
        assets
    } else {
        md(env, assets, pool.shares, pool.assets.max(1))
    }
}

/// Assets redeemed for `shares` against a pool of `(assets, shares)`.
pub fn to_assets(env: &Env, shares: i128, pool: &Snapshot) -> i128 {
    if pool.shares == 0 {
        0
    } else {
        md(env, shares, pool.assets, pool.shares)
    }
}

/// Assets per share, 7 decimals.
pub fn pps(env: &Env, pool: &Snapshot) -> i128 {
    if pool.shares == 0 {
        SCALE
    } else {
        md(env, pool.assets, SCALE, pool.shares)
    }
}

pub fn pool(state: &State) -> Snapshot {
    Snapshot { assets: state.total_assets, shares: state.total_shares }
}

/// Shares a pending deposit has turned into, if its epoch has closed.
pub fn converted_deposit(env: &Env, state: &State, user: &Address) -> i128 {
    match storage::deposit(env, user) {
        Some(d) if d.epoch < state.epoch => to_shares(env, d.amount, &storage::snapshot(env, d.epoch)),
        _ => 0,
    }
}

/// Assets a withdrawal request is worth, if its epoch has closed.
pub fn claimable(env: &Env, state: &State, user: &Address) -> i128 {
    match storage::withdrawal(env, user) {
        Some(w) if w.epoch < state.epoch => to_assets(env, w.shares, &storage::snapshot(env, w.epoch)),
        _ => 0,
    }
}

/// Materializes a processed pending deposit into the user's share balance.
pub fn sync_user(env: &Env, state: &State, user: &Address) {
    if let Some(d) = storage::deposit(env, user) {
        if d.epoch < state.epoch {
            let minted = to_shares(env, d.amount, &storage::snapshot(env, d.epoch));
            storage::set_shares(env, user, storage::shares(env, user) + minted);
            storage::set_deposit(env, user, None);
        }
    }
}

/// Closes the current epoch: snapshots the pool, sets aside queued
/// withdrawals and admits queued deposits, all at the same price.
pub fn process_boundary(env: &Env, state: &mut State) {
    let snap = pool(state);
    storage::set_snapshot(env, state.epoch, &snap);

    let out = to_assets(env, state.queued_shares, &snap);
    state.total_assets -= out;
    state.reserved += out;
    state.total_shares -= state.queued_shares;
    state.queued_shares = 0;

    state.total_shares += to_shares(env, state.pending_total, &snap);
    state.total_assets += state.pending_total;
    state.pending_total = 0;

    state.epoch += 1;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn share_pricing() {
        let env = Env::default();
        assert_eq!(to_shares(&env, 50, &Snapshot { assets: 0, shares: 0 }), 50);
        assert_eq!(to_shares(&env, 50, &Snapshot { assets: 200, shares: 100 }), 25);
    }

    #[test]
    fn worthless_shares_cannot_dilute_newcomers() {
        let env = Env::default();
        let minted = to_shares(&env, 50, &Snapshot { assets: 0, shares: 100 });
        assert_eq!(minted, 5_000);
        // The newcomer owns 5000/5100 of a 50-stroop pool: 49 stroops, losing at most one.
        assert_eq!(to_assets(&env, minted, &Snapshot { assets: 50, shares: 5_100 }), 49);
    }
}
