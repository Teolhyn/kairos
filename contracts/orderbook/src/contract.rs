use kairos_shared::{
    interfaces::OptionsCoreClient,
    types::{Series, Side},
};
use soroban_sdk::{contract, contractimpl, panic_with_error, Address, BytesN, ContractExecutable, Env, Vec};

use crate::{
    errors::Error,
    events,
    helpers::{engine, matching},
    storage,
    types::{Level, Order, PlaceResult, SeriesStats, TimeInForce, Top, VenueStats},
};

/// Most entries a view returns.
pub const MAX_VIEW: u32 = 100;

#[contract]
pub struct OrderBook;

fn core(env: &Env) -> OptionsCoreClient<'_> {
    OptionsCoreClient::new(env, &storage::core(env))
}

/// Validates an order and loads its series.
fn checked_series(env: &Env, series_id: u32, price: i128, size: i128) -> Series {
    if size <= 0 {
        panic_with_error!(env, Error::InvalidSize);
    }
    if !matching::valid_price(price) {
        panic_with_error!(env, Error::InvalidPrice);
    }
    let core = core(env);
    if core.is_paused() {
        panic_with_error!(env, Error::Paused);
    }
    let series = core.get_series(&series_id);
    if env.ledger().timestamp() >= series.expiry {
        panic_with_error!(env, Error::Expired);
    }
    series
}

fn load(env: &Env, order_id: u64) -> Order {
    storage::order(env, order_id).unwrap_or_else(|| panic_with_error!(env, Error::OrderNotFound))
}

#[contractimpl]
impl OrderBook {
    pub fn __constructor(env: Env, admin: Address, core: Address) {
        let usdc = OptionsCoreClient::new(&env, &core).usdc();
        storage::init(&env, &admin, &core, &usdc);
        storage::bump_instance(&env);
    }

    /// Places a limit order. Buys escrow USDC (premium plus taker fee on the
    /// filled part); sells escrow longs the owner already holds.
    pub fn place_order(
        env: Env,
        owner: Address,
        series_id: u32,
        side: Side,
        price: i128,
        size: i128,
        tif: TimeInForce,
    ) -> PlaceResult {
        owner.require_auth();
        let series = checked_series(&env, series_id, price, size);
        storage::bump_instance(&env);
        engine::place(&env, &owner, &series, side, price, size, tif)
    }

    /// Writes `size` new options (locking the owner's collateral in the core)
    /// and sells them in one call. Covered-call and cash-secured-put sellers
    /// use this.
    pub fn sell_to_open(
        env: Env,
        owner: Address,
        series_id: u32,
        price: i128,
        size: i128,
        tif: TimeInForce,
    ) -> PlaceResult {
        owner.require_auth();
        let series = checked_series(&env, series_id, price, size);
        core(&env).write(&owner, &series_id, &size, &owner);
        storage::bump_instance(&env);
        engine::place(&env, &owner, &series, Side::Sell, price, size, tif)
    }

    pub fn cancel_order(env: Env, owner: Address, order_id: u64) {
        owner.require_auth();
        let order = load(&env, order_id);
        if order.owner != owner {
            panic_with_error!(&env, Error::Unauthorized);
        }
        engine::cancel(&env, &order);
    }

    /// After expiry anyone may clear a series' book; escrow goes back to owners.
    pub fn purge_expired(env: Env, series_id: u32, max: u32) -> u32 {
        let series = core(&env).get_series(&series_id);
        if env.ledger().timestamp() < series.expiry {
            panic_with_error!(&env, Error::NotExpired);
        }
        engine::purge(&env, series_id, max.min(MAX_VIEW))
    }

    /// Sets the smallest premium value (USDC, 7 decimals) an order may rest with.
    pub fn set_min_notional(env: Env, min_notional: i128) {
        storage::admin(&env).require_auth();
        if min_notional < 0 {
            panic_with_error!(&env, Error::InvalidSize);
        }
        storage::set_min_notional(&env, min_notional);
        events::MinNotionalSet { min_notional }.publish(&env);
    }

    pub fn upgrade(env: Env, wasm_hash: BytesN<32>) {
        storage::admin(&env).require_auth();
        env.deployer().update_current_contract(ContractExecutable::Wasm(wasm_hash));
    }

    // ---- views -------------------------------------------------------------

    pub fn admin(env: Env) -> Address {
        storage::admin(&env)
    }

    pub fn core(env: Env) -> Address {
        storage::core(&env)
    }

    pub fn min_notional(env: Env) -> i128 {
        storage::min_notional(&env)
    }

    pub fn get_order(env: Env, order_id: u64) -> Order {
        load(&env, order_id)
    }

    /// Resting orders on one side, best first.
    pub fn orders(env: Env, series_id: u32, side: Side, limit: u32) -> Vec<Order> {
        let mut out = Vec::new(&env);
        for e in storage::book(&env, series_id, side).iter().take(limit.min(MAX_VIEW) as usize) {
            out.push_back(load(&env, e.id));
        }
        out
    }

    /// Aggregated price levels on one side, best first.
    pub fn depth(env: Env, series_id: u32, side: Side, levels: u32) -> Vec<Level> {
        let mut out: Vec<Level> = Vec::new(&env);
        for e in storage::book(&env, series_id, side).iter() {
            match out.last() {
                Some(mut l) if l.price == e.price => {
                    l.size += e.size;
                    l.orders += 1;
                    out.set(out.len() - 1, l);
                }
                _ if out.len() >= levels.min(MAX_VIEW) => break,
                _ => out.push_back(Level { price: e.price, size: e.size, orders: 1 }),
            }
        }
        out
    }

    /// Best bid and ask with the size resting at each.
    pub fn top(env: Env, series_id: u32) -> Top {
        let mut top = Top::default();
        if let Some(l) = Self::depth(env.clone(), series_id, Side::Buy, 1).first() {
            top.bid = l.price;
            top.bid_size = l.size;
        }
        if let Some(l) = Self::depth(env, series_id, Side::Sell, 1).first() {
            top.ask = l.price;
            top.ask_size = l.size;
        }
        top
    }

    pub fn user_orders(env: Env, owner: Address) -> Vec<Order> {
        let mut out = Vec::new(&env);
        for id in storage::user_orders(&env, &owner).iter() {
            out.push_back(load(&env, id));
        }
        out
    }

    pub fn series_stats(env: Env, series_id: u32) -> SeriesStats {
        storage::series_stats(&env, series_id)
    }

    pub fn stats(env: Env) -> VenueStats {
        storage::stats(&env)
    }
}
