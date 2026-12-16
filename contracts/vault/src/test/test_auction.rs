//! The round's Dutch auction: pricing, partial fills, fees and fill-time guards.
use kairos_shared::math::{self, auction_rate, Rounding};
use soroban_sdk::{
    testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke},
    Address, IntoVal,
};

use super::setup::{Fixture, AUCTION, DAY, EXPIRY, ONE, STRIKE, T0};
use crate::{Error, Guard};

fn err<T>(e: Error) -> Result<T, Result<soroban_sdk::Error, soroban_sdk::InvokeError>> {
    Err(Ok(e.into()))
}

/// A vault holding 10,000 XLM with a live round.
fn live() -> Fixture {
    let f = Fixture::new();
    let a = f.depositor(10_000 * ONE);
    f.vault.deposit(&a, &(10_000 * ONE));
    f.start();
    f
}

#[test]
fn start_round_offers_everything_and_locks_nothing() {
    let f = live();
    let r = f.vault.round().unwrap();
    let tte = EXPIRY - T0;
    assert_eq!((r.size, r.sold, r.collateral, r.premium), (10_000 * ONE, 0, 0, 0));
    assert_eq!((r.start_rate, r.floor_rate), (auction_rate(100, tte).unwrap(), auction_rate(10, tte).unwrap()));
    assert_eq!((r.spot_ref, r.auction_start, r.assets_at_start), (ONE / 4, T0, 10_000 * ONE));
    // Nothing moved yet: all XLM is still in the vault.
    assert_eq!(f.xlm.balance(&f.vault.address), 10_000 * ONE);
    assert!(f.vault.info().round_active);
    let call = r.series_id;
    assert_eq!(f.vault.try_start_round(&Address::generate(&f.env), &call), err(Error::RoundActive));
}

#[test]
fn price_falls_linearly_then_holds_at_the_floor() {
    let f = live();
    let r = f.vault.round().unwrap();
    // A call's collateral is one unit, so the price per option is the rate.
    assert_eq!(f.vault.auction().unwrap().price, r.start_rate);
    f.warp(T0 + AUCTION / 2, ONE / 4);
    assert_eq!(f.vault.auction().unwrap().price, r.floor_rate + (r.start_rate - r.floor_rate) / 2);
    f.warp(T0 + AUCTION, ONE / 4);
    assert_eq!(f.vault.auction().unwrap().price, r.floor_rate);
    f.warp(T0 + 3 * AUCTION, ONE / 4);
    let a = f.vault.auction().unwrap();
    assert_eq!((a.price, a.remaining, a.min_fill, a.guard), (r.floor_rate, 10_000 * ONE, 100 * ONE, Guard::Open));
}

#[test]
fn partial_fills_each_pay_the_price_of_their_moment() {
    let f = live();
    let fees = f.core.fees();
    let r = f.vault.round().unwrap();

    f.warp(T0 + 600, ONE / 4);
    let p1 = f.vault.auction().unwrap().price;
    let alice = f.depositor(1_000 * ONE);
    let cost1 = f.vault.buy(&alice, &(4_000 * ONE), &p1);
    assert_eq!(cost1, math::premium(p1, 4_000 * ONE, Rounding::Up).unwrap());

    f.warp(T0 + 3_000, ONE / 4);
    let p2 = f.vault.auction().unwrap().price;
    assert!(p2 < p1);
    let bob = f.depositor(1_000 * ONE);
    let cost2 = f.vault.buy(&bob, &(6_000 * ONE), &p2);
    assert_eq!(cost2, math::premium(p2, 6_000 * ONE, Rounding::Up).unwrap());

    // Longs went straight to the buyers; the vault is short all of it.
    assert_eq!(f.core.long_balance(&r.series_id, &alice), 4_000 * ONE);
    assert_eq!(f.core.long_balance(&r.series_id, &bob), 6_000 * ONE);
    assert_eq!(f.core.short_balance(&r.series_id, &f.vault.address), 10_000 * ONE);

    // Buyers paid the price plus the taker fee.
    let fee1 = math::fee(cost1, fees.taker_bps).unwrap();
    let fee2 = math::fee(cost2, fees.taker_bps).unwrap();
    assert_eq!(f.xlm.balance(&alice), 1_000 * ONE - cost1 - fee1);
    assert_eq!(f.xlm.balance(&bob), 1_000 * ONE - cost2 - fee2);
    // The vault paid its performance fee out of each fill.
    let perf1 = math::fee(cost1, fees.vault_performance_bps).unwrap();
    let perf2 = math::fee(cost2, fees.vault_performance_bps).unwrap();
    assert_eq!(f.xlm.balance(&f.treasury), fee1 + fee2 + perf1 + perf2);

    let r = f.vault.round().unwrap();
    let kept = cost1 - perf1 + cost2 - perf2;
    assert_eq!((r.sold, r.collateral, r.proceeds, r.premium), (10_000 * ONE, 10_000 * ONE, cost1 + cost2, kept));
    assert_eq!(f.vault.info().total_assets, 10_000 * ONE + kept);
    // Only the kept premium sits in the vault; the collateral is in the core.
    assert_eq!(f.xlm.balance(&f.vault.address), kept);
    assert_eq!(f.vault.auction().unwrap().guard, Guard::SoldOut);
    assert_eq!(f.vault.try_buy(&bob, &ONE, &p2), err(Error::NothingToSell));
}

#[test]
fn fill_size_and_price_limits() {
    let f = live();
    let price = f.vault.auction().unwrap().price;
    let buyer = f.depositor(10_000 * ONE);
    // Below 1% of the round.
    assert_eq!(f.vault.try_buy(&buyer, &(99 * ONE), &price), err(Error::FillTooSmall));
    // More than is left.
    assert_eq!(f.vault.try_buy(&buyer, &(10_001 * ONE), &price), err(Error::NothingToSell));
    // An offer below the auction's price.
    assert_eq!(f.vault.try_buy(&buyer, &(100 * ONE), &(price - 1)), err(Error::PriceBelowAuction));
    f.vault.buy(&buyer, &(9_950 * ONE), &price);
    // What is left may be taken even though it is under the minimum fill.
    f.vault.buy(&buyer, &(50 * ONE), &price);
    assert_eq!(f.vault.round().unwrap().sold, 10_000 * ONE);
}

#[test]
fn buyer_pays_exactly_its_offer() {
    let f = live();
    // The offer was made at the start; the price has fallen since.
    let offer = f.vault.auction().unwrap().price;
    f.warp(T0 + 900, ONE / 4);
    assert!(f.vault.auction().unwrap().price < offer);
    let buyer = f.depositor(1_000 * ONE);
    let cost = f.vault.buy(&buyer, &(100 * ONE), &offer);
    assert_eq!(cost, math::premium(offer, 100 * ONE, Rounding::Up).unwrap());
}

#[test]
fn no_sale_once_the_strike_is_too_close() {
    let f = live();
    let buyer = f.depositor(1_000 * ONE);
    // 0.29: the 0.30 call is 3.4% out of the money, under the 5% minimum.
    f.warp(T0 + 60, 29 * ONE / 100);
    let a = f.vault.auction().unwrap();
    assert_eq!(a.guard, Guard::NotOtm);
    assert_eq!(f.vault.try_buy(&buyer, &(100 * ONE), &a.price), err(Error::NotOutOfTheMoney));
    assert_eq!(f.vault.try_reprice(), err(Error::RepriceNotAllowed));
}

#[test]
fn spot_move_pauses_sales_until_repriced() {
    let f = live();
    let buyer = f.depositor(1_000 * ONE);
    assert_eq!(f.vault.try_reprice(), err(Error::RepriceNotAllowed));

    // Spot +4%, past the 2% guard, the strike still 15% out of the money.
    let moved_at = T0 + 1_800;
    f.warp(moved_at, 26 * ONE / 100);
    let a = f.vault.auction().unwrap();
    assert_eq!(a.guard, Guard::SpotMoved);
    assert_eq!(f.vault.try_buy(&buyer, &(100 * ONE), &a.price), err(Error::SpotMoved));

    let r = f.vault.reprice();
    let tte = EXPIRY - moved_at;
    assert_eq!((r.spot_ref, r.auction_start), (26 * ONE / 100, moved_at));
    assert_eq!(r.start_rate, auction_rate(100, tte).unwrap());
    let a = f.vault.auction().unwrap();
    assert_eq!((a.price, a.guard), (r.start_rate, Guard::Open));
    f.vault.buy(&buyer, &(100 * ONE), &a.price);
}

#[test]
fn sales_close_before_expiry_and_need_a_fresh_price() {
    let f = live();
    let buyer = f.depositor(1_000 * ONE);
    let price = f.vault.auction().unwrap().price;
    // The oracle has not reported for an hour: stale.
    f.env.ledger().set_timestamp(T0 + 3_600);
    assert_eq!(f.vault.auction().unwrap().guard, Guard::Stale);
    assert!(f.vault.try_buy(&buyer, &(100 * ONE), &price).is_err());
    // Inside the last day: closed.
    f.warp(EXPIRY - DAY + 1, ONE / 4);
    assert_eq!(f.vault.auction().unwrap().guard, Guard::Closed);
    assert_eq!(f.vault.try_buy(&buyer, &(100 * ONE), &price), err(Error::SaleClosed));
}

/// Without blanket mocking: the buyer authorizes only `buy` and its own two
/// payments. The vault's collateral transfer into the core is authorized by
/// the vault itself (`authorize_as_current_contract`).
#[test]
fn buy_with_real_auth() {
    let f = live();
    let fees = f.core.fees();
    let buyer = f.depositor(1_000 * ONE);
    let price = f.vault.auction().unwrap().price;
    let amount = 1_000 * ONE;
    let cost = math::premium(price, amount, Rounding::Up).unwrap();
    let fee = math::fee(cost, fees.taker_bps).unwrap();
    f.env.mock_auths(&[MockAuth {
        address: &buyer,
        invoke: &MockAuthInvoke {
            contract: &f.vault.address,
            fn_name: "buy",
            args: (buyer.clone(), amount, price).into_val(&f.env),
            sub_invokes: &[
                MockAuthInvoke {
                    contract: &f.xlm.address,
                    fn_name: "transfer",
                    args: (buyer.clone(), f.vault.address.clone(), cost).into_val(&f.env),
                    sub_invokes: &[],
                },
                MockAuthInvoke {
                    contract: &f.xlm.address,
                    fn_name: "transfer",
                    args: (buyer.clone(), f.treasury.clone(), fee).into_val(&f.env),
                    sub_invokes: &[],
                },
            ],
        },
    }]);
    assert_eq!(f.vault.buy(&buyer, &amount, &price), cost);
    let r = f.vault.round().unwrap();
    assert_eq!(f.core.long_balance(&r.series_id, &buyer), amount);
    assert_eq!(r.collateral, amount);
    assert_eq!(STRIKE, r.strike);
}
