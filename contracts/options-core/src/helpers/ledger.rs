//! Balance mutations. Every change to longs, shorts or collateral goes through
//! here, so series totals and the position index can never drift.
use soroban_sdk::{panic_with_error, Address, Env};

use crate::{errors::Error, storage};

fn add(env: &Env, a: i128, b: i128) -> i128 {
    a.checked_add(b).unwrap_or_else(|| panic_with_error!(env, Error::MathOverflow))
}

/// Mints `amount` longs to `long_to` and shorts to `writer`, backed by `collateral`.
pub fn mint(env: &Env, id: u32, writer: &Address, long_to: &Address, amount: i128, collateral: i128) {
    let l = storage::long(env, id, long_to);
    storage::set_long(env, id, long_to, add(env, l, amount));
    let s = storage::short(env, id, writer);
    storage::set_short(env, id, writer, add(env, s, amount));
    let c = storage::writer_collateral(env, id, writer);
    storage::set_writer_collateral(env, id, writer, add(env, c, collateral));

    let mut t = storage::totals(env, id);
    t.long = add(env, t.long, amount);
    t.short = add(env, t.short, amount);
    t.collateral = add(env, t.collateral, collateral);
    storage::set_totals(env, id, &t);

    storage::index_position(env, long_to, id);
    storage::index_position(env, writer, id);
}

/// Moves longs between accounts.
pub fn move_long(env: &Env, id: u32, from: &Address, to: &Address, amount: i128) {
    let f = storage::long(env, id, from);
    if f < amount {
        panic_with_error!(env, Error::InsufficientLong);
    }
    storage::set_long(env, id, from, f - amount);
    let t = storage::long(env, id, to);
    storage::set_long(env, id, to, add(env, t, amount));
    storage::index_position(env, to, id);
    storage::unindex_if_empty(env, from, id);
}

/// Burns longs (redemption or close).
pub fn burn_long(env: &Env, id: u32, holder: &Address, amount: i128) {
    let l = storage::long(env, id, holder);
    if l < amount {
        panic_with_error!(env, Error::InsufficientLong);
    }
    storage::set_long(env, id, holder, l - amount);
    let mut t = storage::totals(env, id);
    t.long -= amount;
    storage::set_totals(env, id, &t);
}

/// Burns shorts, debiting `writer_debit` from the writer's collateral, of
/// which `released` leaves the series (the rest stays to pay long holders).
///
/// The caller transfers `released` out of the contract.
pub fn burn_short(env: &Env, id: u32, writer: &Address, amount: i128, writer_debit: i128, released: i128) {
    let s = storage::short(env, id, writer);
    if s < amount {
        panic_with_error!(env, Error::InsufficientShort);
    }
    let c = storage::writer_collateral(env, id, writer);
    if c < writer_debit || writer_debit < released {
        panic_with_error!(env, Error::MathOverflow);
    }
    storage::set_short(env, id, writer, s - amount);
    storage::set_writer_collateral(env, id, writer, c - writer_debit);
    let mut t = storage::totals(env, id);
    t.short -= amount;
    t.collateral -= released;
    storage::set_totals(env, id, &t);
}

/// Records collateral leaving the series to pay a long holder.
pub fn pay_out(env: &Env, id: u32, amount: i128) {
    let mut t = storage::totals(env, id);
    t.collateral -= amount;
    storage::set_totals(env, id, &t);
}
