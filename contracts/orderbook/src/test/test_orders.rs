extern crate std;

use kairos_shared::types::Side;
use soroban_sdk::{
    testutils::{AuthorizedFunction, AuthorizedInvocation, Ledger},
    IntoVal, Symbol,
};

use super::setup::{Fixture, CENT, EXPIRY, ONE};
use crate::{Error, TimeInForce};

#[test]
fn resting_bid_escrows_and_cancel_refunds() {
    let f = Fixture::new();
    let b = f.trader();
    let r = f.bid(&b, 3 * CENT, 10 * ONE);
    assert_eq!((r.filled, r.rested), (0, 10 * ONE));
    assert_eq!(f.usdc.balance(&f.book.address), 3 * ONE / 10);
    let o = f.book.get_order(&r.order_id);
    assert_eq!((o.side, o.escrow, o.size), (Side::Buy, 3 * ONE / 10, 10 * ONE));
    assert_eq!(f.book.user_orders(&b).len(), 1);

    f.book.cancel_order(&b, &r.order_id);
    assert_eq!(f.spent(&b), 0);
    assert_eq!(f.book.user_orders(&b).len(), 0);
    assert_eq!(f.book.try_get_order(&r.order_id), Err(Ok(Error::OrderNotFound.into())));
}

#[test]
fn bid_auth_tree_is_one_usdc_transfer() {
    let f = Fixture::new();
    let b = f.trader();
    f.bid(&b, 3 * CENT, 10 * ONE);
    assert_eq!(
        f.env.auths()[0].1,
        AuthorizedInvocation {
            function: AuthorizedFunction::Contract((
                f.book.address.clone(),
                Symbol::new(&f.env, "place_order"),
                (b.clone(), f.put, Side::Buy, 3 * CENT, 10 * ONE, TimeInForce::Gtc).into_val(&f.env),
            )),
            sub_invocations: std::vec![AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    f.usdc.address.clone(),
                    Symbol::new(&f.env, "transfer"),
                    (b.clone(), f.book.address.clone(), 3 * ONE / 10).into_val(&f.env),
                )),
                sub_invocations: std::vec![],
            }],
        }
    );
}

#[test]
fn sell_to_open_then_taker_buy_pays_maker_and_fee() {
    let f = Fixture::new();
    let (m, t) = (f.trader(), f.trader());
    let r = f.ask(&m, 2 * CENT, 100 * ONE); // writes 100 puts: 20 USDC collateral
    assert_eq!(r.rested, 100 * ONE);
    let ask_id = r.order_id;
    assert_eq!(f.core.short_balance(&f.put, &m), 100 * ONE);
    assert_eq!(f.core.long_balance(&f.put, &f.book.address), 100 * ONE);

    let r = f.book.place_order(&t, &f.put, &Side::Buy, &(3 * CENT), &(40 * ONE), &TimeInForce::Gtc);
    // Fills at the maker's 0.02, not the taker's 0.03 limit.
    assert_eq!((r.filled, r.rested, r.premium), (40 * ONE, 0, 8 * ONE / 10));
    assert_eq!(r.fee, 24_000); // 30 bps of 0.8 USDC
    assert_eq!(f.spent(&t), 8 * ONE / 10 + 24_000);
    assert_eq!(f.long(&t), 40 * ONE);
    assert_eq!(f.usdc.balance(&f.treasury), 24_000);
    // Maker: paid 20 collateral, received 0.8 premium.
    assert_eq!(f.spent(&m), 20 * ONE - 8 * ONE / 10);
    assert_eq!(f.book.get_order(&ask_id).size, 60 * ONE);
    assert_eq!(f.usdc.balance(&f.book.address), 0);

    let s = f.book.series_stats(&f.put);
    assert_eq!((s.last_price, s.volume, s.trades), (2 * CENT, 40 * ONE, 1));
    assert_eq!(f.book.stats().fees, 24_000);
}

#[test]
fn taker_sell_into_bids_receives_premium_minus_fee() {
    let f = Fixture::new();
    let (b, s) = (f.trader(), f.trader());
    f.bid(&b, 5 * CENT, 10 * ONE);
    let r = f.book.sell_to_open(&s, &f.put, &(4 * CENT), &(10 * ONE), &TimeInForce::Gtc);
    assert_eq!((r.filled, r.premium, r.fee), (10 * ONE, ONE / 2, 15_000));
    assert_eq!(f.long(&b), 10 * ONE);
    // Seller locked 2 USDC collateral and received 0.5 - 0.0015.
    assert_eq!(f.spent(&s), 2 * ONE - (ONE / 2 - 15_000));
    assert_eq!(f.spent(&b), ONE / 2);
    assert_eq!(f.usdc.balance(&f.book.address), 0);
    assert_eq!(f.book.user_orders(&b).len(), 0);
}

#[test]
fn partial_fills_never_overdraw_buy_escrow() {
    let f = Fixture::new();
    let (b, s) = (f.trader(), f.trader());
    // 0.0003 * 3.3333333 does not divide evenly.
    let r = f.bid(&b, 3 * CENT / 100, 33_333_333);
    let escrow = f.book.get_order(&r.order_id).escrow;
    for _ in 0..3 {
        f.book.sell_to_open(&s, &f.put, &(3 * CENT / 100), &11_111_111, &TimeInForce::Ioc);
    }
    assert_eq!(f.book.user_orders(&b).len(), 0);
    assert_eq!(f.usdc.balance(&f.book.address), 0);
    assert_eq!(f.spent(&b), escrow);
    assert_eq!(f.long(&b), 33_333_333);
}

#[test]
fn ioc_drops_remainder_and_post_only_rejects_cross() {
    let f = Fixture::new();
    let (m, t) = (f.trader(), f.trader());
    f.ask(&m, 2 * CENT, ONE);
    let r = f.book.place_order(&t, &f.put, &Side::Buy, &(2 * CENT), &(5 * ONE), &TimeInForce::Ioc);
    assert_eq!((r.filled, r.rested, r.order_id), (ONE, 0, 0));
    assert_eq!(f.book.user_orders(&t).len(), 0);

    f.ask(&m, 2 * CENT, ONE);
    assert_eq!(
        f.book.try_place_order(&t, &f.put, &Side::Buy, &(2 * CENT), &ONE, &TimeInForce::PostOnly),
        Err(Ok(Error::WouldCross.into()))
    );
    let r = f.book.place_order(&t, &f.put, &Side::Buy, &CENT, &ONE, &TimeInForce::PostOnly);
    assert_eq!(r.rested, ONE);
}

#[test]
fn self_trade_cancels_resting_order() {
    let f = Fixture::new();
    let (m, other) = (f.trader(), f.trader());
    f.ask(&m, 2 * CENT, ONE); // m's own ask, best
    f.ask(&other, 3 * CENT, ONE);
    let r = f.book.place_order(&m, &f.put, &Side::Buy, &(3 * CENT), &ONE, &TimeInForce::Gtc);
    // m's ask was cancelled (longs returned), then m bought from `other`.
    assert_eq!(r.filled, ONE);
    assert_eq!(r.premium, 3 * CENT);
    assert_eq!(f.long(&m), 2 * ONE);
    assert_eq!(f.book.depth(&f.put, &Side::Sell, &10).len(), 0);
}

#[test]
fn validation_errors() {
    let f = Fixture::new();
    let t = f.trader();
    let place = |price: i128, size: i128| f.book.try_place_order(&t, &f.put, &Side::Buy, &price, &size, &TimeInForce::Gtc);
    assert_eq!(place(CENT, 0), Err(Ok(Error::InvalidSize.into())));
    assert_eq!(place(CENT + 1, ONE), Err(Ok(Error::InvalidPrice.into())));
    assert_eq!(place(0, ONE), Err(Ok(Error::InvalidPrice.into())));

    f.core.pause(&f.admin);
    assert_eq!(place(CENT, ONE), Err(Ok(Error::Paused.into())));
    f.core.unpause();

    let r = f.bid(&t, CENT, ONE);
    let stranger = f.trader();
    assert_eq!(f.book.try_cancel_order(&stranger, &r.order_id), Err(Ok(Error::Unauthorized.into())));

    f.env.ledger().set_timestamp(EXPIRY);
    assert_eq!(place(CENT, ONE), Err(Ok(Error::Expired.into())));
}

#[test]
fn cancel_works_while_paused() {
    let f = Fixture::new();
    let m = f.trader();
    let r = f.ask(&m, 2 * CENT, ONE);
    f.core.pause(&f.admin);
    f.book.cancel_order(&m, &r.order_id);
    assert_eq!(f.long(&m), ONE);
}

#[test]
fn purge_after_expiry_refunds_everyone() {
    let f = Fixture::new();
    let (a, b) = (f.trader(), f.trader());
    f.bid(&a, CENT, 10 * ONE);
    f.ask(&b, 5 * CENT, 10 * ONE);
    assert_eq!(f.book.try_purge_expired(&f.put, &10), Err(Ok(Error::NotExpired.into())));
    f.env.ledger().set_timestamp(EXPIRY);
    assert_eq!(f.book.purge_expired(&f.put, &10), 2);
    assert_eq!(f.spent(&a), 0);
    assert_eq!(f.long(&b), 10 * ONE);
    assert_eq!(f.usdc.balance(&f.book.address), 0);
}

#[test]
fn dust_cannot_rest() {
    let f = Fixture::new();
    f.book.set_min_notional(&(ONE / 10)); // 0.1 USDC
    assert_eq!(f.book.min_notional(), ONE / 10);
    let (b, s) = (f.trader(), f.trader());

    // 0.03 * 3 = 0.09 USDC: too small to rest, as GTC or post-only.
    assert_eq!(f.book.try_place_order(&b, &f.put, &Side::Buy, &(3 * CENT), &(3 * ONE), &TimeInForce::Gtc), Err(Ok(Error::OrderTooSmall.into())));
    assert_eq!(
        f.book.try_sell_to_open(&s, &f.put, &(3 * CENT), &(3 * ONE), &TimeInForce::PostOnly),
        Err(Ok(Error::OrderTooSmall.into()))
    );
    // Exactly the floor rests.
    let r = f.bid(&b, 5 * CENT, 2 * ONE);
    assert_eq!(r.rested, 2 * ONE);

    // A small IOC may still take liquidity.
    let r2 = f.book.sell_to_open(&s, &f.put, &(5 * CENT), &ONE, &TimeInForce::Ioc);
    assert_eq!(r2.filled, ONE);

    // That left the bid at 1 option (0.05 USDC), below the floor: it is refunded, not kept.
    assert_eq!(f.book.try_get_order(&r.order_id), Err(Ok(Error::OrderNotFound.into())));
    assert_eq!(f.book.depth(&f.put, &Side::Buy, &10).len(), 0);
    assert_eq!(f.spent(&b), 5 * CENT); // paid for the one option it bought
    assert_eq!(f.long(&b), ONE);
}

#[test]
fn dust_remainder_after_fills_is_dropped() {
    let f = Fixture::new();
    f.book.set_min_notional(&(ONE / 10));
    let (m, t) = (f.trader(), f.trader());
    f.ask(&m, 5 * CENT, 10 * ONE);
    // Buys 10 and would rest 1 at 0.05 (0.05 USDC): the remainder is dropped.
    let r = f.book.place_order(&t, &f.put, &Side::Buy, &(5 * CENT), &(11 * ONE), &TimeInForce::Gtc);
    assert_eq!((r.filled, r.rested, r.order_id), (10 * ONE, 0, 0));
    assert_eq!(f.book.user_orders(&t).len(), 0);
}

#[test]
fn depth_tracks_partial_fills() {
    let f = Fixture::new();
    let (m, t) = (f.trader(), f.trader());
    f.ask(&m, 5 * CENT, 10 * ONE);
    f.book.place_order(&t, &f.put, &Side::Buy, &(5 * CENT), &(4 * ONE), &TimeInForce::Ioc);
    let lvl = f.book.depth(&f.put, &Side::Sell, &1).get(0).unwrap();
    assert_eq!((lvl.price, lvl.size, lvl.orders), (5 * CENT, 6 * ONE, 1));
    assert_eq!(f.book.top(&f.put).ask_size, 6 * ONE);
}

#[test]
fn only_admin_sets_min_notional() {
    let f = Fixture::new();
    f.env.mock_auths(&[]);
    assert!(f.book.try_set_min_notional(&1).is_err());
}

#[test]
fn order_ids_encode_where_the_order_rests() {
    let f = Fixture::new();
    let (b, s) = (f.trader(), f.trader());
    let bid = f.bid(&b, 5 * CENT, 10 * ONE).order_id;
    let ask = f.ask(&s, 9 * CENT, 10 * ONE).order_id;
    assert_ne!(bid, ask);
    for (id, side) in [(bid, Side::Buy), (ask, Side::Sell)] {
        let o = f.book.get_order(&id);
        assert_eq!((o.id, o.series_id, o.side), (id, f.put, side));
        assert_eq!(id >> 32, f.put as u64);
    }
    // No per-order storage entry: the order lives in its book side only.
    assert_eq!(f.book.orders(&f.put, &Side::Buy, &10).get(0).unwrap().id, bid);
    f.book.cancel_order(&b, &bid);
    assert_eq!(f.book.try_get_order(&bid), Err(Ok(crate::Error::OrderNotFound.into())));
    assert_eq!(f.book.get_order(&ask).size, 10 * ONE);
}

#[test]
fn escrow_held_by_the_book_is_not_indexed() {
    let f = Fixture::new();
    let s = f.trader();
    f.ask(&s, 9 * CENT, 10 * ONE);
    // The book holds the escrowed longs, but keeps no position index: one
    // shared index entry would grow under concurrent placements.
    assert_eq!(f.core.long_balance(&f.put, &f.book.address), 10 * ONE);
    assert_eq!(f.core.positions(&f.book.address).len(), 0);
    assert_eq!(f.core.positions(&s).len(), 1);
}
