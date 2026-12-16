//! Typed access to order book state.
use kairos_shared::{
    ttl::{INSTANCE_BUMP, INSTANCE_THRESHOLD, PERSISTENT_BUMP, PERSISTENT_THRESHOLD},
    types::Side,
};
use soroban_sdk::{contracttype, Address, Env, IntoVal, TryFromVal, Val, Vec};

use crate::types::{Order, SeriesStats, VenueStats};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    // instance
    Admin,
    Core,
    Usdc,
    NextOrderId,
    Stats,
    MinNotional,
    // persistent
    /// Resting orders of one series and side, best first. Orders live only
    /// here (no per-order entry), so placing one touches entries known before
    /// its id is assigned and concurrent placements never invalidate each
    /// other's footprint.
    Book(u32, Side),
    UserOrders(Address),
    SeriesStats(u32),
}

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

fn set_vec<T: IntoVal<Env, Val> + TryFromVal<Env, Val>>(env: &Env, key: &DataKey, v: &Vec<T>) {
    if v.is_empty() {
        env.storage().persistent().remove(key);
    } else {
        set_p(env, key, v);
    }
}

pub fn admin(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Admin).unwrap()
}

pub fn core(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Core).unwrap()
}

pub fn usdc(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Usdc).unwrap()
}

pub fn init(env: &Env, admin: &Address, core: &Address, usdc: &Address) {
    let s = env.storage().instance();
    s.set(&DataKey::Admin, admin);
    s.set(&DataKey::Core, core);
    s.set(&DataKey::Usdc, usdc);
}

/// Smallest premium value (USDC, 7 decimals) a resting order may have: 0.1 USDC.
pub const DEFAULT_MIN_NOTIONAL: i128 = 1_000_000;

pub fn min_notional(env: &Env) -> i128 {
    env.storage().instance().get(&DataKey::MinNotional).unwrap_or(DEFAULT_MIN_NOTIONAL)
}

pub fn set_min_notional(env: &Env, v: i128) {
    env.storage().instance().set(&DataKey::MinNotional, &v);
}

/// Low bits of an order id: a venue-wide sequence number.
const SEQ_BITS: u32 = 31;

/// A new order id for `series_id`/`side`. The id encodes where the order
/// rests (`series_id << 32 | side << 31 | seq`), so it can be found from the
/// id alone; `seq` only has to be unique within one book side.
pub fn next_order_id(env: &Env, series_id: u32, side: Side) -> u64 {
    let seq: u64 = env.storage().instance().get(&DataKey::NextOrderId).unwrap_or(0) + 1;
    env.storage().instance().set(&DataKey::NextOrderId, &seq);
    ((series_id as u64) << 32) | ((side as u64) << SEQ_BITS) | (seq & ((1 << SEQ_BITS) - 1)).max(1)
}

/// Where an order id says its order rests.
pub fn locate(id: u64) -> (u32, Side) {
    let side = if (id >> SEQ_BITS) & 1 == 1 { Side::Sell } else { Side::Buy };
    ((id >> 32) as u32, side)
}

pub fn stats(env: &Env) -> VenueStats {
    env.storage().instance().get(&DataKey::Stats).unwrap_or_default()
}

pub fn set_stats(env: &Env, s: &VenueStats) {
    env.storage().instance().set(&DataKey::Stats, s);
}

/// Finds a resting order by id.
pub fn order(env: &Env, id: u64) -> Option<Order> {
    let (series_id, side) = locate(id);
    book(env, series_id, side).iter().find(|o| o.id == id)
}

pub fn book(env: &Env, series_id: u32, side: Side) -> Vec<Order> {
    get_p(env, &DataKey::Book(series_id, side)).unwrap_or(Vec::new(env))
}

pub fn set_book(env: &Env, series_id: u32, side: Side, orders: &Vec<Order>) {
    set_vec(env, &DataKey::Book(series_id, side), orders);
}

pub fn user_orders(env: &Env, owner: &Address) -> Vec<u64> {
    get_p(env, &DataKey::UserOrders(owner.clone())).unwrap_or(Vec::new(env))
}

pub fn set_user_orders(env: &Env, owner: &Address, ids: &Vec<u64>) {
    set_vec(env, &DataKey::UserOrders(owner.clone()), ids);
}

pub fn series_stats(env: &Env, series_id: u32) -> SeriesStats {
    get_p(env, &DataKey::SeriesStats(series_id)).unwrap_or_default()
}

pub fn set_series_stats(env: &Env, series_id: u32, s: &SeriesStats) {
    set_p(env, &DataKey::SeriesStats(series_id), s);
}
