//! Deposits, withdrawals, round starts and settlement.
use kairos_shared::types::OptionKind;
use soroban_sdk::{testutils::Address as _, Address};

use super::setup::{params, Fixture, AUCTION, DAY, EXPIRY, ONE, STRIKE, T0};
use crate::{Error, OptionVault, VaultParams};

fn err<T>(e: Error) -> Result<T, Result<soroban_sdk::Error, soroban_sdk::InvokeError>> {
    Err(Ok(e.into()))
}

/// Sells `amount` of the live round at the current price; returns the vault's net premium.
fn sell(f: &Fixture, amount: i128) -> i128 {
    let price = f.vault.auction().unwrap().price;
    let buyer = f.depositor(1_000 * ONE);
    let before = f.vault.round().unwrap().premium;
    f.vault.buy(&buyer, &amount, &price);
    f.vault.round().unwrap().premium - before
}

#[test]
fn idle_deposits_and_withdrawals_are_instant() {
    let f = Fixture::new();
    let a = f.depositor(1_000 * ONE);
    assert_eq!(f.vault.deposit(&a, &(1_000 * ONE)), 1_000 * ONE);
    let info = f.vault.info();
    assert_eq!((info.total_assets, info.total_shares, info.pps), (1_000 * ONE, 1_000 * ONE, ONE));
    assert_eq!(f.vault.withdraw(&a, &(400 * ONE)), 400 * ONE);
    assert_eq!(f.xlm.balance(&a), 400 * ONE);
    assert_eq!(f.vault.position(&a).shares, 600 * ONE);
    assert_eq!(f.vault.try_withdraw(&a, &(601 * ONE)), err(Error::InsufficientShares));
}

#[test]
fn otm_round_grows_share_price_and_processes_queues() {
    let f = Fixture::new();
    let (a, b) = (f.depositor(10_000 * ONE), f.depositor(5_000 * ONE));
    f.vault.deposit(&a, &(10_000 * ONE));
    f.start();
    let net = sell(&f, 10_000 * ONE);

    // During the round: b's deposit and a's withdrawal queue.
    assert_eq!(f.vault.deposit(&b, &(5_000 * ONE)), 0);
    assert_eq!(f.vault.withdraw(&a, &(2_000 * ONE)), 0);
    let pa = f.vault.position(&a);
    assert_eq!((pa.shares, pa.queued_shares, pa.claimable), (8_000 * ONE, 2_000 * ONE, 0));
    assert_eq!(f.vault.try_claim(&a), err(Error::NothingToClaim));
    assert_eq!(f.vault.try_settle_round(), err(Error::RoundNotExpired));

    f.finish_round(ONE / 4); // expires OTM
    let h = f.vault.history();
    assert_eq!(h.len(), 1);
    let r = h.get(0).unwrap();
    assert_eq!((r.loss, r.pps_start, r.size, r.sold, r.premium), (0, ONE, 10_000 * ONE, 10_000 * ONE, net));
    let pps = (10_000 * ONE + net) * ONE / (10_000 * ONE);
    assert_eq!(r.pps_end, pps);

    // a claims 2000 shares at the closing price.
    assert_eq!(f.vault.claim(&a), 2_000 * ONE * (10_000 * ONE + net) / (10_000 * ONE));
    // b's 5000 XLM converted at the same price.
    let pb = f.vault.position(&b);
    assert_eq!(pb.pending_deposit, 0);
    assert_eq!(pb.shares, 5_000 * ONE * (8_000 * ONE) / (8_000 * ONE + 8_000 * ONE * net / (10_000 * ONE)));
    // Everything is accounted for: vault balance = assets + reserved (0 after claim).
    let info = f.vault.info();
    assert_eq!(f.xlm.balance(&f.vault.address), info.total_assets + info.reserved);
    assert!(!info.round_active && f.vault.round().is_none());
}

#[test]
fn itm_round_loses_only_on_what_sold() {
    let f = Fixture::new();
    let a = f.depositor(10_000 * ONE);
    f.vault.deposit(&a, &(10_000 * ONE));
    f.start();
    let net = sell(&f, 4_000 * ONE);
    // XLM rallies to 0.60: calls at 0.30 pay (0.6-0.3)/0.6 = 0.5 XLM each, on 4,000 sold.
    f.finish_round(6 * ONE / 10);
    let r = f.vault.history().get(0).unwrap();
    assert_eq!((r.sold, r.collateral, r.loss), (4_000 * ONE, 4_000 * ONE, 2_000 * ONE));
    assert_eq!(f.vault.info().total_assets, 8_000 * ONE + net);
    assert_eq!(f.vault.withdraw(&a, &(10_000 * ONE)), 8_000 * ONE + net);
    assert_eq!(f.xlm.balance(&f.vault.address), 0);
}

#[test]
fn unsold_round_settles_flat() {
    let f = Fixture::new();
    let a = f.depositor(1_000 * ONE);
    f.vault.deposit(&a, &(1_000 * ONE));
    f.start();
    f.finish_round(6 * ONE / 10);
    let r = f.vault.history().get(0).unwrap();
    assert_eq!((r.sold, r.loss, r.premium, r.pps_start, r.pps_end), (0, 0, 0, ONE, ONE));
    assert_eq!(f.vault.withdraw(&a, &(1_000 * ONE)), 1_000 * ONE);
}

#[test]
fn queued_deposit_never_shares_the_rounds_loss() {
    let f = Fixture::new();
    let (early, late) = (f.depositor(10_000 * ONE), f.depositor(10_000 * ONE));
    f.vault.deposit(&early, &(10_000 * ONE));
    f.start();
    let net = sell(&f, 10_000 * ONE);
    f.vault.deposit(&late, &(10_000 * ONE));
    f.finish_round(6 * ONE / 10); // loses 5,000
    let pl = f.vault.position(&late);
    assert_eq!(pl.assets, 10_000 * ONE - 1); // converted at the closing price, rounding down
    let pe = f.vault.position(&early);
    assert_eq!(pe.assets, 5_000 * ONE + net);
}

#[test]
fn cancel_pending_deposit() {
    let f = Fixture::new();
    let (a, b) = (f.depositor(1_000 * ONE), f.depositor(100 * ONE));
    f.vault.deposit(&a, &(1_000 * ONE));
    assert_eq!(f.vault.try_cancel_deposit(&b), err(Error::NoPendingDeposit));
    f.start();
    f.vault.deposit(&b, &(100 * ONE));
    assert_eq!(f.vault.cancel_deposit(&b), 100 * ONE);
    assert_eq!(f.xlm.balance(&b), 100 * ONE);
    assert_eq!(f.vault.info().pending_deposits, 0);
}

#[test]
fn deposit_cap() {
    let f = Fixture::new();
    let a = f.depositor(2_000_000 * ONE);
    assert_eq!(f.vault.try_deposit(&a, &(1_000_001 * ONE)), err(Error::CapExceeded));
    assert_eq!(f.vault.try_deposit(&a, &0), err(Error::InvalidAmount));
}

#[test]
fn cash_secured_put_vault_sizes_and_prices_by_strike() {
    let f = Fixture::new();
    let v = Fixture::register(&f.env, &f.admin, &f.core, "XLM Cash-Secured Put", OptionKind::Put, &f.usdc.address);
    let a = f.funded(&f.usdc, 1_000 * ONE);
    v.deposit(&a, &(1_000 * ONE));
    let put = f.series(OptionKind::Put, ONE / 5, EXPIRY); // 20% OTM
    let round = v.start_round(&a, &put);
    assert_eq!(round.size, 5_000 * ONE);
    // A put's collateral is the strike, so the price is the rate times 0.20 USDC.
    let auction = v.auction().unwrap();
    assert_eq!(auction.price, (round.start_rate + 4) / 5);
    let buyer = f.funded(&f.usdc, 1_000 * ONE);
    v.buy(&buyer, &(5_000 * ONE), &auction.price);
    assert_eq!(v.round().unwrap().collateral, 1_000 * ONE);
    // XLM crashes to 0.10: puts pay 0.10 each = 500 USDC.
    f.warp(EXPIRY, ONE / 10);
    assert_eq!(v.settle_round().loss, 500 * ONE);
}

#[test]
fn start_guards() {
    let f = Fixture::new();
    let anyone = Address::generate(&f.env);
    let call = f.series(OptionKind::Call, STRIKE, EXPIRY);
    assert_eq!(f.vault.try_start_round(&anyone, &call), err(Error::NothingToDeploy));
    let a = f.depositor(1_000 * ONE);
    f.vault.deposit(&a, &(1_000 * ONE));

    let near = f.series(OptionKind::Call, 26 * ONE / 100, EXPIRY); // 4% OTM < 5%
    assert_eq!(f.vault.try_start_round(&anyone, &near), err(Error::NotOutOfTheMoney));
    let far = f.series(OptionKind::Call, 35 * ONE / 100, EXPIRY); // 40% OTM > 30%
    assert_eq!(f.vault.try_start_round(&anyone, &far), err(Error::NotOutOfTheMoney));
    let put = f.series(OptionKind::Put, ONE / 5, EXPIRY);
    assert_eq!(f.vault.try_start_round(&anyone, &put), err(Error::WrongSeries));
    // Must leave the whole auction before the one-day cutoff.
    let tight = f.series(OptionKind::Call, STRIKE, T0 + DAY + AUCTION - 300);
    assert_eq!(f.vault.try_start_round(&anyone, &tight), err(Error::ExpiryOutOfRange));
    let long = f.series(OptionKind::Call, STRIKE, T0 + 30 * DAY);
    assert_eq!(f.vault.try_start_round(&anyone, &long), err(Error::ExpiryOutOfRange));
    assert_eq!(f.vault.try_settle_round(), err(Error::NoRound));
    assert_eq!(f.vault.try_reprice(), err(Error::NoRound));
    f.vault.start_round(&anyone, &call);
}

#[test]
fn params_are_bounded() {
    let f = Fixture::new();
    let bad = |p: VaultParams| assert_eq!(f.vault.try_set_params(&p), err(Error::InvalidParams));
    bad(VaultParams { floor_mult_bps: 0, ..params() });
    bad(VaultParams { floor_mult_bps: 14_000, ..params() }); // above the start
    bad(VaultParams { start_mult_bps: 30_001, floor_mult_bps: 6_000, ..params() });
    bad(VaultParams { vol_mult_bps: 4_999, ..params() });
    bad(VaultParams { min_vol_bps: 0, ..params() });
    bad(VaultParams { min_vol_bps: 40_000, ..params() }); // above the max
    bad(VaultParams { max_vol_bps: 50_001, ..params() });
    bad(VaultParams { vol_records: 21, ..params() });
    bad(VaultParams { min_vol_samples: 20, ..params() }); // not below the records
    bad(VaultParams { max_otm_bps: 400, ..params() }); // below the minimum
    bad(VaultParams { auction_secs: 0, ..params() });
    bad(VaultParams { auction_secs: 2 * DAY, ..params() });
    bad(VaultParams { max_spot_move_bps: 0, ..params() });
    bad(VaultParams { max_spot_move_bps: 5_000, ..params() });
    bad(VaultParams { min_fill_bps: 10_001, ..params() });
    f.vault.set_params(&VaultParams { auction_secs: 600, ..params() });
    assert_eq!(f.vault.info().params.auction_secs, 600);
    let _ = OptionVault;
}
