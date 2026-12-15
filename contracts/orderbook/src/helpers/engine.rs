//! The matching engine: walks the opposite side, records fills, then settles
//! all token movements in a fixed order (pull from the owner first, then pay
//! out), so the owner signs at most one USDC transfer and one option transfer.
use kairos_shared::{
    interfaces::OptionsCoreClient,
    math::{self, Rounding},
    types::{Series, Side},
};
use soroban_sdk::{panic_with_error, token, Address, Env, Vec};

use super::matching::{crosses, insert_index};
use crate::{
    errors::Error,
    events,
    storage,
    types::{BookEntry, Order, PlaceResult, TimeInForce},
};

/// Most book entries one call may touch (fills plus self-trade cancels).
pub const MAX_FILLS: u32 = 16;
/// Most resting orders per series and side.
pub const MAX_ORDERS_PER_SIDE: u32 = 100;
/// Most open orders per account.
pub const MAX_OPEN_ORDERS_PER_USER: u32 = 50;

fn overflow(env: &Env) -> ! {
    panic_with_error!(env, Error::MathOverflow)
}

fn core(env: &Env) -> OptionsCoreClient<'_> {
    OptionsCoreClient::new(env, &storage::core(env))
}

fn usdc(env: &Env) -> token::TokenClient<'_> {
    token::TokenClient::new(env, &storage::usdc(env))
}

/// (maker, order id, price, size, premium)
type Fill = (Address, u64, i128, i128, i128);

/// Premium value of `size` options at `price`, rounded down.
fn notional(env: &Env, price: i128, size: i128) -> i128 {
    math::premium(price, size, Rounding::Down).unwrap_or_else(|| overflow(env))
}

/// Matches an incoming order and rests any remainder (per `tif`).
/// The caller has already authenticated `owner` and validated the inputs.
pub fn place(
    env: &Env,
    owner: &Address,
    series: &Series,
    side: Side,
    price: i128,
    size: i128,
    tif: TimeInForce,
) -> PlaceResult {
    let sid = series.id;
    let opp = side.opposite();
    let mut book = storage::book(env, sid, opp);
    let top_crosses = |b: &Vec<BookEntry>| b.first().is_some_and(|e| crosses(side, price, e.price));

    if tif == TimeInForce::PostOnly && top_crosses(&book) {
        panic_with_error!(env, Error::WouldCross);
    }

    // ---- 1. match (storage only) ---------------------------------------
    let min_notional = storage::min_notional(env);
    let mut remaining = size;
    let mut fills: Vec<Fill> = Vec::new(env);
    let mut steps = 0;
    while remaining > 0 && steps < MAX_FILLS && top_crosses(&book) {
        steps += 1;
        let top = book.pop_front().unwrap();
        let mut maker = storage::order(env, top.id).unwrap();
        if maker.owner == *owner {
            // Self-trade prevention: the resting order is cancelled.
            release(env, &maker);
            forget(env, &maker);
            continue;
        }
        let q = remaining.min(maker.size);
        let premium = match side {
            // Taker buys from a resting sell: pays the maker's price, rounded up.
            Side::Buy => math::premium(maker.price, q, Rounding::Up).unwrap_or_else(|| overflow(env)),
            // Taker sells into a resting buy: paid from the maker's escrow.
            Side::Sell if q == maker.size => maker.escrow,
            Side::Sell => math::premium(maker.price, q, Rounding::Up)
                .unwrap_or_else(|| overflow(env))
                .min(maker.escrow),
        };
        if side == Side::Sell {
            maker.escrow -= premium;
        }
        maker.size -= q;
        remaining -= q;
        fills.push_back((maker.owner.clone(), maker.id, maker.price, q, premium));
        if maker.size == 0 {
            forget(env, &maker);
        } else if notional(env, maker.price, maker.size) < min_notional {
            // A remainder too small to rest would only clog the book: refund it.
            release(env, &maker);
            forget(env, &maker);
        } else {
            storage::set_order(env, &maker);
            book.push_front(BookEntry { size: maker.size, ..top });
        }
    }
    storage::set_book(env, sid, opp, &book);

    let filled = size - remaining;
    let mut premium_total: i128 = 0;
    for f in fills.iter() {
        premium_total = premium_total.checked_add(f.4).unwrap_or_else(|| overflow(env));
    }
    let fees = core(env).fees();
    let fee = math::fee(premium_total, fees.taker_bps).unwrap_or_else(|| overflow(env));

    // A GTC remainder rests only if it no longer crosses (the fill cap may
    // have stopped matching early); otherwise it is dropped like an IOC.
    let mut rested = if tif != TimeInForce::Ioc && remaining > 0 && !top_crosses(&book) { remaining } else { 0 };
    // Dust may trade but not rest: an order that would only rest is rejected,
    // a dust remainder after fills is dropped like an IOC.
    if rested > 0 && notional(env, price, rested) < min_notional {
        if filled == 0 {
            panic_with_error!(env, Error::OrderTooSmall);
        }
        rested = 0;
    }
    let rest_escrow = match side {
        Side::Buy if rested > 0 => math::premium(price, rested, Rounding::Up).unwrap_or_else(|| overflow(env)),
        _ => 0,
    };

    // ---- 2. settle tokens ------------------------------------------------
    let this = env.current_contract_address();
    let core = core(env);
    let usdc = usdc(env);
    match side {
        Side::Buy => {
            let pull = premium_total + fee + rest_escrow;
            if pull > 0 {
                usdc.transfer(owner, &this, &pull);
            }
            for f in fills.iter() {
                if f.4 > 0 {
                    usdc.transfer(&this, &f.0, &f.4);
                }
            }
            if filled > 0 {
                core.transfer(&this, owner, &sid, &filled);
            }
        }
        Side::Sell => {
            let pull = filled + rested;
            if pull > 0 {
                core.transfer(owner, &this, &sid, &pull);
            }
            for f in fills.iter() {
                core.transfer(&this, &f.0, &sid, &f.3);
            }
            let proceeds = premium_total - fee;
            if proceeds > 0 {
                usdc.transfer(&this, owner, &proceeds);
            }
        }
    }
    if fee > 0 {
        usdc.transfer(&this, &fees.treasury, &fee);
    }

    // ---- 3. rest, record, emit -------------------------------------------
    let order_id = if rested > 0 { rest(env, owner, sid, side, price, rested, rest_escrow) } else { 0 };
    record(env, sid, &fills, filled, premium_total, fee);
    for f in fills.iter() {
        events::Trade {
            series_id: sid,
            maker: f.0,
            taker: owner.clone(),
            maker_order_id: f.1,
            taker_side: side,
            price: f.2,
            size: f.3,
            premium: f.4,
        }
        .publish(env);
    }
    PlaceResult { order_id, filled, premium: premium_total, fee, rested }
}

/// Adds a resting order to its side of the book.
fn rest(env: &Env, owner: &Address, sid: u32, side: Side, price: i128, size: i128, escrow: i128) -> u64 {
    let mut entries = storage::book(env, sid, side);
    if entries.len() >= MAX_ORDERS_PER_SIDE {
        panic_with_error!(env, Error::BookFull);
    }
    let mut mine = storage::user_orders(env, owner);
    if mine.len() >= MAX_OPEN_ORDERS_PER_USER {
        panic_with_error!(env, Error::TooManyOrders);
    }
    let id = storage::next_order_id(env);
    let order = Order {
        id,
        owner: owner.clone(),
        series_id: sid,
        side,
        price,
        size,
        escrow,
        created_at: env.ledger().timestamp(),
    };
    storage::set_order(env, &order);
    entries.insert(insert_index(&entries, side, price), BookEntry { price, id, size });
    storage::set_book(env, sid, side, &entries);
    mine.push_back(id);
    storage::set_user_orders(env, owner, &mine);
    events::OrderPlaced { series_id: sid, owner: owner.clone(), order_id: id, side, price, size }.publish(env);
    id
}

/// Returns an order's escrow to its owner.
fn release(env: &Env, order: &Order) {
    let this = env.current_contract_address();
    match order.side {
        Side::Buy if order.escrow > 0 => usdc(env).transfer(&this, &order.owner, &order.escrow),
        Side::Sell if order.size > 0 => core(env).transfer(&this, &order.owner, &order.series_id, &order.size),
        _ => {}
    }
    events::OrderCancelled {
        series_id: order.series_id,
        owner: order.owner.clone(),
        order_id: order.id,
        size: order.size,
    }
    .publish(env);
}

/// Deletes an order and its owner index entry. Book entries are the caller's job.
fn forget(env: &Env, order: &Order) {
    storage::remove_order(env, order.id);
    let mut mine = storage::user_orders(env, &order.owner);
    if let Some(i) = mine.first_index_of(order.id) {
        mine.remove(i);
        storage::set_user_orders(env, &order.owner, &mine);
    }
}

/// Cancels a resting order: refunds escrow and removes it everywhere.
pub fn cancel(env: &Env, order: &Order) {
    let mut entries = storage::book(env, order.series_id, order.side);
    if let Some(i) = entries.iter().position(|e| e.id == order.id) {
        entries.remove(i as u32);
        storage::set_book(env, order.series_id, order.side, &entries);
    }
    release(env, order);
    forget(env, order);
}

/// Cancels up to `max` resting orders of a series (both sides). Returns how many.
pub fn purge(env: &Env, sid: u32, max: u32) -> u32 {
    let mut n = 0;
    for side in [Side::Buy, Side::Sell] {
        let mut entries = storage::book(env, sid, side);
        while n < max {
            let Some(e) = entries.pop_front() else { break };
            if let Some(o) = storage::order(env, e.id) {
                release(env, &o);
                forget(env, &o);
            }
            n += 1;
        }
        storage::set_book(env, sid, side, &entries);
    }
    n
}

fn record(env: &Env, sid: u32, fills: &Vec<Fill>, filled: i128, premium: i128, fee: i128) {
    if fills.is_empty() {
        return;
    }
    let mut s = storage::series_stats(env, sid);
    s.last_price = fills.last().unwrap().2;
    s.volume += filled;
    s.premium += premium;
    s.trades += fills.len();
    storage::set_series_stats(env, sid, &s);
    let mut v = storage::stats(env);
    v.premium += premium;
    v.fees += fee;
    v.trades += fills.len() as u64;
    storage::set_stats(env, &v);
}
