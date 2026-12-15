//! Typed access to contract state. No business rules live here.
use kairos_shared::{
    ttl::{INSTANCE_BUMP, INSTANCE_THRESHOLD, PERSISTENT_BUMP, PERSISTENT_THRESHOLD},
    types::{FeeConfig, Series, Settlement},
};
use soroban_sdk::{contracttype, Address, Env, IntoVal, Symbol, TryFromVal, Val, Vec};

use crate::types::{PriceSource, SeriesKey, SeriesTotals, UnderlyingConfig};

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
    // persistent
    Lister(Address),
    Underlying(Symbol),
    Series(u32),
    SeriesKey(SeriesKey),
    Totals(u32),
    Settlement(u32),
    SeriesPriceSource(u32),
    Long(u32, Address),
    Short(u32, Address),
    WriterCollateral(u32, Address),
    Positions(Address),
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

pub fn long(env: &Env, id: u32, who: &Address) -> i128 {
    get_p(env, &DataKey::Long(id, who.clone())).unwrap_or(0)
}

pub fn set_long(env: &Env, id: u32, who: &Address, v: i128) {
    set_amount(env, &DataKey::Long(id, who.clone()), v);
}

pub fn short(env: &Env, id: u32, who: &Address) -> i128 {
    get_p(env, &DataKey::Short(id, who.clone())).unwrap_or(0)
}

pub fn set_short(env: &Env, id: u32, who: &Address, v: i128) {
    set_amount(env, &DataKey::Short(id, who.clone()), v);
}

pub fn writer_collateral(env: &Env, id: u32, who: &Address) -> i128 {
    get_p(env, &DataKey::WriterCollateral(id, who.clone())).unwrap_or(0)
}

pub fn set_writer_collateral(env: &Env, id: u32, who: &Address, v: i128) {
    set_amount(env, &DataKey::WriterCollateral(id, who.clone()), v);
}

// ---- position index ---------------------------------------------------------

pub fn position_ids(env: &Env, who: &Address) -> Vec<u32> {
    get_p(env, &DataKey::Positions(who.clone())).unwrap_or(Vec::new(env))
}

/// Adds `id` to the account's index (best effort, bounded).
pub fn index_position(env: &Env, who: &Address, id: u32) {
    let mut ids = position_ids(env, who);
    if ids.contains(id) || ids.len() >= MAX_INDEXED_POSITIONS {
        return;
    }
    ids.push_back(id);
    set_p(env, &DataKey::Positions(who.clone()), &ids);
}

/// Removes `id` from the index once the account holds nothing in it.
pub fn unindex_if_empty(env: &Env, who: &Address, id: u32) {
    if long(env, id, who) != 0 || short(env, id, who) != 0 {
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
