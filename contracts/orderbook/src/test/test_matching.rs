use kairos_shared::types::Side;

use super::setup::{Fixture, CENT, ONE};
use crate::{helpers::engine::MAX_FILLS, TimeInForce};

#[test]
fn price_then_time_priority() {
    let f = Fixture::new();
    let (m1, m2, m3, t) = (f.trader(), f.trader(), f.trader(), f.trader());
    f.ask(&m1, 3 * CENT, ONE);
    f.ask(&m2, 2 * CENT, ONE);
    f.ask(&m3, 2 * CENT, ONE); // same price as m2, later

    let asks = f.book.orders(&f.put, &Side::Sell, &10);
    assert_eq!(asks.get(0).unwrap().owner, m2);
    assert_eq!(asks.get(1).unwrap().owner, m3);
    assert_eq!(asks.get(2).unwrap().owner, m1);

    let r = f.book.place_order(&t, &f.put, &Side::Buy, &(3 * CENT), &(15 * ONE / 10), &TimeInForce::Gtc);
    assert_eq!(r.filled, 15 * ONE / 10);
    assert_eq!(r.premium, 3 * CENT); // 1 @ 0.02 + 0.5 @ 0.02
    assert_eq!(f.usdc.balance(&m2) - 1_000_000 * ONE + 2 * ONE / 10, 2 * CENT);
    assert_eq!(f.book.orders(&f.put, &Side::Sell, &10).get(0).unwrap().size, ONE / 2);
}

#[test]
fn sweep_rests_remainder_at_limit() {
    let f = Fixture::new();
    let (m, t) = (f.trader(), f.trader());
    f.ask(&m, 2 * CENT, ONE);
    f.ask(&m, 3 * CENT, ONE);
    f.ask(&m, 6 * CENT, ONE);
    let r = f.book.place_order(&t, &f.put, &Side::Buy, &(4 * CENT), &(5 * ONE), &TimeInForce::Gtc);
    assert_eq!((r.filled, r.rested, r.premium), (2 * ONE, 3 * ONE, 5 * CENT));
    let top = f.book.top(&f.put);
    assert_eq!((top.bid, top.bid_size, top.ask, top.ask_size), (4 * CENT, 3 * ONE, 6 * CENT, ONE));
}

#[test]
fn depth_aggregates_levels() {
    let f = Fixture::new();
    let (a, b) = (f.trader(), f.trader());
    f.bid(&a, 2 * CENT, ONE);
    f.bid(&b, 2 * CENT, 2 * ONE);
    f.bid(&a, CENT, 5 * ONE);
    let d = f.book.depth(&f.put, &Side::Buy, &10);
    assert_eq!(d.len(), 2);
    let l0 = d.get(0).unwrap();
    assert_eq!((l0.price, l0.size, l0.orders), (2 * CENT, 3 * ONE, 2));
    assert_eq!(f.book.depth(&f.put, &Side::Buy, &1).len(), 1);
}

#[test]
fn fill_cap_bounds_work_and_drops_crossing_remainder() {
    let f = Fixture::new();
    f.env.cost_estimate().budget().reset_unlimited();
    let t = f.trader();
    for _ in 0..(MAX_FILLS + 4) {
        let m = f.trader();
        f.ask(&m, 2 * CENT, ONE);
    }
    let r = f.book.place_order(&t, &f.put, &Side::Buy, &(2 * CENT), &(100 * ONE), &TimeInForce::Gtc);
    assert_eq!(r.filled, MAX_FILLS as i128 * ONE);
    // The rest would still cross, so it is dropped rather than resting crossed.
    assert_eq!(r.rested, 0);
    assert_eq!(f.book.orders(&f.put, &Side::Sell, &100).len(), 4);
}
