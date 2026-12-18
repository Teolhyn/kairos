//! The round's Dutch auction: pricing, partial fills, fees and fill-time guards.
use kairos_shared::{
    math::{self, Rounding},
    pricing::{self, WAD},
    BPS, SCALE,
};
use soroban_sdk::{
    testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke},
    Address, IntoVal,
};

use super::setup::{params, Fixture, AUCTION, DAY, EXPIRY, HIST_VOL_BPS, ONE, STRIKE, T0};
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

/// Start rate, floor rate and value (per option, vault asset) of a call
/// valued at `vol_bps` before the smile: the contract's formula.
fn expected(spot: i128, strike: i128, tte: u64, vol_bps: u32) -> (i128, i128, i128) {
    let p = params();
    let smiled = pricing::smile_vol_bps(vol_bps, spot, strike).unwrap();
    let rate = pricing::option_rate(true, spot, strike, tte, smiled).unwrap();
    let at = |m: u32| math::mul_div(rate, m as i128, BPS * (WAD / SCALE), Rounding::Down).unwrap();
    (at(p.start_mult_bps), at(p.floor_mult_bps), math::mul_div(SCALE, rate, WAD, Rounding::Down).unwrap())
}

#[test]
fn start_round_offers_everything_and_locks_nothing() {
    let f = live();
    let r = f.vault.round().unwrap();
    let tte = EXPIRY - T0;
    assert_eq!((r.size, r.sold, r.collateral, r.premium), (10_000 * ONE, 0, 0, 0));
    // Volatility measured from the oracle's history, then Black-Scholes.
    assert!(r.vol_bps.abs_diff(HIST_VOL_BPS) <= 2, "{}", r.vol_bps);
    assert_eq!((r.start_rate, r.floor_rate, r.value), expected(ONE / 4, STRIKE, tte, r.vol_bps));
    // The auction runs from 1.3x to 0.6x the value.
    assert!((r.start_rate - r.value * 13 / 10).abs() <= 1 && (r.floor_rate - r.value * 6 / 10).abs() <= 1);
    // Sanity against the float model: a 20% OTM weekly call at ~81% vol
    // (~95% after the smile) is worth about 0.5% of the underlying.
    assert!(r.value > 3 * ONE / 1_000 && r.value < 8 * ONE / 1_000, "{}", r.value);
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

    let before = f.vault.round().unwrap();
    let r = f.vault.reprice();
    let tte = EXPIRY - moved_at;
    assert_eq!((r.spot_ref, r.auction_start), (26 * ONE / 100, moved_at));
    // Re-valued at the new spot: the call is nearer the money, so worth more.
    assert_eq!((r.start_rate, r.floor_rate, r.value), expected(26 * ONE / 100, STRIKE, tte, r.vol_bps));
    assert!(r.value > before.value);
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

#[test]
fn nearer_strikes_and_higher_volatility_start_higher() {
    let f = Fixture::new();
    let a = f.depositor(10_000 * ONE);
    f.vault.deposit(&a, &(10_000 * ONE));
    // A 27c call (8% OTM) against the standard 30c one (20% OTM).
    let near = f.series(kairos_shared::types::OptionKind::Call, 27 * ONE / 100, EXPIRY);
    let r = f.vault.start_round(&Address::generate(&f.env), &near);
    let (far_start, _, _) = expected(ONE / 4, STRIKE, EXPIRY - T0, r.vol_bps);
    assert!(r.start_rate > 2 * far_start);

    // Wilder history (2.5% swings): measured volatility hits the 300% cap.
    let g = Fixture::new();
    let a = g.depositor(10_000 * ONE);
    g.vault.deposit(&a, &(10_000 * ONE));
    let asset = kairos_shared::types::Asset::Other(soroban_sdk::Symbol::new(&g.env, "XLM"));
    for i in 1..=20u64 {
        let p = if i % 2 == 1 { ONE / 4 * 10_000_000 * 41 / 40 } else { ONE / 4 * 10_000_000 };
        g.oracle.set_price(&asset, &p, &(T0 - T0 % 300 - i * 300));
    }
    let r = g.start();
    assert_eq!(r.vol_bps, params().max_vol_bps);
}

#[test]
fn a_thin_oracle_history_cannot_price_a_round() {
    let f = Fixture::new();
    let a = f.depositor(10_000 * ONE);
    f.vault.deposit(&a, &(10_000 * ONE));
    // Only 5 earlier records: 5 returns, under the 10 required.
    f.env.ledger().set_timestamp(T0 + 30 * 300);
    f.set_price_with_history(ONE / 4, 5);
    let call = f.series(kairos_shared::types::OptionKind::Call, STRIKE, EXPIRY);
    assert_eq!(f.vault.try_start_round(&Address::generate(&f.env), &call), err(Error::VolUnavailable));
}

#[test]
fn a_round_needs_an_option_worth_selling() {
    let f = Fixture::new();
    let a = f.depositor(10_000 * ONE);
    f.vault.deposit(&a, &(10_000 * ONE));
    // A 28% OTM call a day out is ~5.7 standard deviations away: worth nothing.
    let soon = T0 + DAY + AUCTION - (T0 + DAY + AUCTION) % 300;
    let far = f.series(kairos_shared::types::OptionKind::Call, 32 * ONE / 100, soon);
    assert_eq!(f.vault.try_start_round(&Address::generate(&f.env), &far), err(Error::ValueTooLow));
    // The same strike a week out is worth selling.
    let later = f.series(kairos_shared::types::OptionKind::Call, 32 * ONE / 100, EXPIRY);
    let r = f.vault.start_round(&Address::generate(&f.env), &later);
    assert!(r.value * 10_000 >= ONE, "{}", r.value);
}
