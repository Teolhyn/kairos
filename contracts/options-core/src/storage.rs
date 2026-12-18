//! Typed access to contract state. No business rules live here.
use kairos_shared::{
    ttl::{INSTANCE_BUMP, INSTANCE_THRESHOLD, PERSISTENT_BUMP, PERSISTENT_THRESHOLD},
    types::{FeeConfig, Series, Settlement},
};
use soroban_sdk::{contracttype, Address, BytesN, Executable, Env, IntoVal, Symbol, TryFromVal, Val, Vec};

use crate::types::{Holding, PriceSource, SeriesKey, SeriesTotals, UnderlyingConfig};

/// Most series an account's position index tracks; beyond it balances are
/// still correct, just not listed by `positions`.
pub const MAX_INDEXED_POSITIONS: u32 = 128;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    // instance
    Admin,
    PendingAdmin,
    Guardian,
    Paused,
    Usdc,
    Fees,
    NextSeriesId,
    Underlyings,
    /// First series id whose balances live in `Holding` entries. Older series
    /// keep the legacy `Long` / `Short` / `WriterCollateral` entries. Set to 1
    /// by the constructor; unset only on a core upgraded from before holdings
    /// existed, until `migrate_holdings` runs.
    HoldingsFrom,
    // persistent
    Lister(Address),
    Underlying(Symbol),
    Series(u32),
    SeriesKey(SeriesKey),
    Totals(u32),
    Settlement(u32),
    SeriesPriceSource(u32),
    Holding(u32, Address),
    Positions(Address),
    /// Contract code whose instances are user accounts (smart wallets) and get a position index.
    AccountCode(BytesN<32>),
    // legacy (series below `HoldingsFrom`)
    Long(u32, Address),
    Short(u32, Address),
    WriterCollateral(u32, Address),
}

// ---- generic helpers --------------------------------------------------------

pub fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
}

fn get_p<V: TryFromVal<Env, Val>>(env: &Env, key: &DataKey) -> Option<V> {
    let v = env.storage().persistent().get(key);
    if v.is_some() {
        env.storage().persistent().extend_ttl(key, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
    }
    v
}

fn set_p<V: IntoVal<Env, Val>>(env: &Env, key: &DataKey, v: &V) {
    env.storage().persistent().set(key, v);
    env.storage().persistent().extend_ttl(key, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
}

/// Writes a balance, deleting the entry when it reaches zero.
fn set_amount(env: &Env, key: &DataKey, v: i128) {
    if v == 0 {
        env.storage().persistent().remove(key);
    } else {
        set_p(env, key, &v);
    }
}

// ---- roles & config ---------------------------------------------------------

pub fn admin(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Admin).unwrap()
}

pub fn set_admin(env: &Env, a: &Address) {
    env.storage().instance().set(&DataKey::Admin, a);
}

pub fn pending_admin(env: &Env) -> Option<Address> {
    env.storage().instance().get(&DataKey::PendingAdmin)
}

pub fn set_pending_admin(env: &Env, a: Option<&Address>) {
    match a {
        Some(a) => env.storage().instance().set(&DataKey::PendingAdmin, a),
        None => env.storage().instance().remove(&DataKey::PendingAdmin),
    }
}

pub fn guardian(env: &Env) -> Option<Address> {
    env.storage().instance().get(&DataKey::Guardian)
}

pub fn set_guardian(env: &Env, g: &Address) {
    env.storage().instance().set(&DataKey::Guardian, g);
}

pub fn is_paused(env: &Env) -> bool {
    env.storage().instance().get(&DataKey::Paused).unwrap_or(false)
}

pub fn set_paused(env: &Env, p: bool) {
    env.storage().instance().set(&DataKey::Paused, &p);
}

pub fn usdc(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Usdc).unwrap()
}

pub fn set_usdc(env: &Env, a: &Address) {
    env.storage().instance().set(&DataKey::Usdc, a);
}

pub fn fees(env: &Env) -> FeeConfig {
    env.storage().instance().get(&DataKey::Fees).unwrap()
}

pub fn set_fees(env: &Env, f: &FeeConfig) {
    env.storage().instance().set(&DataKey::Fees, f);
}

pub fn is_lister(env: &Env, a: &Address) -> bool {
    get_p(env, &DataKey::Lister(a.clone())).unwrap_or(false)
}

pub fn set_lister(env: &Env, a: &Address, enabled: bool) {
    let key = DataKey::Lister(a.clone());
    if enabled {
        set_p(env, &key, &true);
    } else {
        env.storage().persistent().remove(&key);
    }
}

// ---- underlyings ------------------------------------------------------------

pub fn underlyings(env: &Env) -> Vec<Symbol> {
    env.storage().instance().get(&DataKey::Underlyings).unwrap_or(Vec::new(env))
}

pub fn underlying(env: &Env, s: &Symbol) -> Option<UnderlyingConfig> {
    get_p(env, &DataKey::Underlying(s.clone()))
}

pub fn set_underlying(env: &Env, cfg: &UnderlyingConfig) {
    let mut all = underlyings(env);
    if !all.contains(&cfg.symbol) {
        all.push_back(cfg.symbol.clone());
        env.storage().instance().set(&DataKey::Underlyings, &all);
    }
    set_p(env, &DataKey::Underlying(cfg.symbol.clone()), cfg);
}

// ---- series -----------------------------------------------------------------

/// Number of series ever listed; ids are `1..=series_count`.
pub fn series_count(env: &Env) -> u32 {
    env.storage().instance().get(&DataKey::NextSeriesId).unwrap_or(0)
}

pub fn next_series_id(env: &Env) -> u32 {
    let id = series_count(env) + 1;
    env.storage().instance().set(&DataKey::NextSeriesId, &id);
    id
}

pub fn series(env: &Env, id: u32) -> Option<Series> {
    get_p(env, &DataKey::Series(id))
}

pub fn set_series(env: &Env, s: &Series) {
    set_p(env, &DataKey::Series(s.id), s);
}

pub fn price_source(env: &Env, id: u32) -> Option<PriceSource> {
    get_p(env, &DataKey::SeriesPriceSource(id))
}

pub fn set_price_source(env: &Env, id: u32, p: &PriceSource) {
    set_p(env, &DataKey::SeriesPriceSource(id), p);
}

pub fn series_by_key(env: &Env, key: &SeriesKey) -> Option<u32> {
    get_p(env, &DataKey::SeriesKey(key.clone()))
}

pub fn set_series_key(env: &Env, key: &SeriesKey, id: u32) {
    set_p(env, &DataKey::SeriesKey(key.clone()), &id);
}

pub fn totals(env: &Env, id: u32) -> SeriesTotals {
    get_p(env, &DataKey::Totals(id)).unwrap_or_default()
}

pub fn set_totals(env: &Env, id: u32, t: &SeriesTotals) {
    set_p(env, &DataKey::Totals(id), t);
}

pub fn settlement(env: &Env, id: u32) -> Option<Settlement> {
    get_p(env, &DataKey::Settlement(id))
}

pub fn set_settlement(env: &Env, id: u32, s: &Settlement) {
    set_p(env, &DataKey::Settlement(id), s);
}

// ---- balances ---------------------------------------------------------------

pub fn holdings_from(env: &Env) -> Option<u32> {
    env.storage().instance().get(&DataKey::HoldingsFrom)
}

pub fn set_holdings_from(env: &Env, id: u32) {
    env.storage().instance().set(&DataKey::HoldingsFrom, &id);
}

/// Whether series `id` keeps its balances in the legacy per-field entries.
fn legacy(env: &Env, id: u32) -> bool {
    holdings_from(env).is_none_or(|from| id < from)
}

pub fn holding(env: &Env, id: u32, who: &Address) -> Holding {
    if legacy(env, id) {
        return Holding {
            long: get_p(env, &DataKey::Long(id, who.clone())).unwrap_or(0),
            short: get_p(env, &DataKey::Short(id, who.clone())).unwrap_or(0),
            collateral: get_p(env, &DataKey::WriterCollateral(id, who.clone())).unwrap_or(0),
        };
    }
    get_p(env, &DataKey::Holding(id, who.clone())).unwrap_or_default()
}

/// Writes a holding, deleting the entry when it is all zero.
fn put_holding(env: &Env, id: u32, who: &Address, h: &Holding) {
    let key = DataKey::Holding(id, who.clone());
    if h.long == 0 && h.short == 0 && h.collateral == 0 {
        env.storage().persistent().remove(&key);
    } else {
        set_p(env, &key, h);
    }
}

pub fn long(env: &Env, id: u32, who: &Address) -> i128 {
    holding(env, id, who).long
}

pub fn set_long(env: &Env, id: u32, who: &Address, v: i128) {
    if legacy(env, id) {
        return set_amount(env, &DataKey::Long(id, who.clone()), v);
    }
    let mut h = holding(env, id, who);
    h.long = v;
    put_holding(env, id, who, &h);
}

pub fn short(env: &Env, id: u32, who: &Address) -> i128 {
    holding(env, id, who).short
}

pub fn set_short(env: &Env, id: u32, who: &Address, v: i128) {
    if legacy(env, id) {
        return set_amount(env, &DataKey::Short(id, who.clone()), v);
    }
    let mut h = holding(env, id, who);
    h.short = v;
    put_holding(env, id, who, &h);
}

pub fn writer_collateral(env: &Env, id: u32, who: &Address) -> i128 {
    holding(env, id, who).collateral
}

pub fn set_writer_collateral(env: &Env, id: u32, who: &Address, v: i128) {
    if legacy(env, id) {
        return set_amount(env, &DataKey::WriterCollateral(id, who.clone()), v);
    }
    let mut h = holding(env, id, who);
    h.collateral = v;
    put_holding(env, id, who, &h);
}

// ---- position index ---------------------------------------------------------

pub fn position_ids(env: &Env, who: &Address) -> Vec<u32> {
    get_p(env, &DataKey::Positions(who.clone())).unwrap_or(Vec::new(env))
}

/// Whether `who` gets a position index. Contracts that hold options for many
/// users (the order book's escrow, vaults) don't: they track their own series,
/// and a shared index they all write would grow under concurrent transactions,
/// so a transaction simulated just before another lands would run out of the
/// write bytes it reserved. A smart wallet is one user's account, so contracts
/// running admin-approved account code are indexed like any account.
fn indexed(env: &Env, who: &Address) -> bool {
    match who.executable() {
        Some(Executable::Wasm(hash)) => is_account_code(env, &hash),
        _ => true,
    }
}

pub fn is_account_code(env: &Env, hash: &BytesN<32>) -> bool {
    get_p(env, &DataKey::AccountCode(hash.clone())).unwrap_or(false)
}

pub fn set_account_code(env: &Env, hash: &BytesN<32>, enabled: bool) {
    let key = DataKey::AccountCode(hash.clone());
    if enabled {
        set_p(env, &key, &true);
    } else {
        env.storage().persistent().remove(&key);
    }
}

/// Adds `id` to the account's index (best effort, bounded).
pub fn index_position(env: &Env, who: &Address, id: u32) {
    if !indexed(env, who) {
        return;
    }
    let mut ids = position_ids(env, who);
    if ids.contains(id) || ids.len() >= MAX_INDEXED_POSITIONS {
        return;
    }
    ids.push_back(id);
    set_p(env, &DataKey::Positions(who.clone()), &ids);
}

/// Removes `id` from the index once the account holds nothing in it.
pub fn unindex_if_empty(env: &Env, who: &Address, id: u32) {
    if !indexed(env, who) {
        return;
    }
    let h = holding(env, id, who);
    if h.long != 0 || h.short != 0 {
        return;
    }
    let mut ids = position_ids(env, who);
    if let Some(i) = ids.first_index_of(id) {
        ids.remove(i);
        if ids.is_empty() {
            env.storage().persistent().remove(&DataKey::Positions(who.clone()));
        } else {
            set_p(env, &DataKey::Positions(who.clone()), &ids);
        }
    }
}
