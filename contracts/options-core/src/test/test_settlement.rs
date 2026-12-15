use kairos_shared::types::OptionKind;

use super::setup::{Fixture, EXPIRY, ONE};
use crate::{contract::MANUAL_SETTLEMENT_GRACE, Error};

#[test]
fn cannot_settle_before_expiry_or_twice() {
    let f = Fixture::new();
    let id = f.series("XLM", OptionKind::Call, ONE / 4, 0);
    assert_eq!(f.core.try_settle_series(&id), Err(Ok(Error::NotExpired.into())));
    f.settle_at("XLM", id, ONE / 2);
    assert_eq!(f.core.try_settle_series(&id), Err(Ok(Error::AlreadySettled.into())));
    let st = f.core.settlement(&id).unwrap();
    assert_eq!((st.price, st.manual), (ONE / 2, false));
}

#[test]
fn itm_call_pays_underlying_minus_fee() {
    let f = Fixture::new();
    let (w, h) = (f.user(), f.user());
    f.fund(&f.xlm, &w, 1_000 * ONE);
    let id = f.series("XLM", OptionKind::Call, ONE / 4, 0); // K = 0.25
    f.core.write(&w, &id, &(1_000 * ONE), &h);
    assert_eq!(f.core.try_redeem(&h, &id), Err(Ok(Error::NotSettled.into())));

    f.settle_at("XLM", id, ONE / 2); // S = 0.50 -> (S-K)/S = 0.5 XLM per option
    assert_eq!(f.core.payout_preview(&id, &(1_000 * ONE)), 500 * ONE);
    let net = f.core.redeem(&h, &id);
    // 10 bps settlement fee on 500 XLM = 0.5 XLM.
    assert_eq!(net, 4995 * ONE / 10);
    assert_eq!(f.xlm.balance(&h), net);
    assert_eq!(f.xlm.balance(&f.treasury), ONE / 2);
    assert_eq!(f.core.settle_short(&w, &id), 500 * ONE);
    assert_eq!(f.xlm.balance(&f.core.address), 0);
    assert_eq!(f.core.try_redeem(&h, &id), Err(Ok(Error::InsufficientLong.into())));
}

#[test]
fn otm_put_returns_all_collateral() {
    let f = Fixture::new();
    let (w, h) = (f.user(), f.user());
    f.fund(&f.usdc, &w, 90_000 * ONE);
    let id = f.series("BTC", OptionKind::Put, 90_000 * ONE, 0);
    f.core.write(&w, &id, &ONE, &h);
    f.settle_at("BTC", id, 95_000 * ONE);
    assert_eq!(f.core.redeem(&h, &id), 0);
    assert_eq!(f.core.settle_short(&w, &id), 90_000 * ONE);
    assert_eq!(f.usdc.balance(&f.treasury), 0);
    assert_eq!(f.core.positions(&w).len(), 0);
    assert_eq!(f.core.positions(&h).len(), 0);
}

#[test]
fn spreads_pay_capped_width() {
    let f = Fixture::new();
    let (w, h) = (f.user(), f.user());
    f.fund(&f.usdc, &w, 100_000 * ONE);
    let id = f.series("BTC", OptionKind::CallSpread, 100_000 * ONE, 110_000 * ONE);
    f.core.write(&w, &id, &(3 * ONE), &h); // 30k collateral
    f.settle_at("BTC", id, 150_000 * ONE);
    let net = f.core.redeem(&h, &id);
    assert_eq!(net, 30_000 * ONE - 30 * ONE); // 10 bps fee
    assert_eq!(f.core.settle_short(&w, &id), 0);
    assert_eq!(f.usdc.balance(&f.core.address), 0);
}

#[test]
fn writers_can_settle_before_holders_redeem() {
    let f = Fixture::new();
    let (w, h) = (f.user(), f.user());
    f.fund(&f.usdc, &w, 1_000 * ONE);
    let id = f.series("XLM", OptionKind::PutSpread, ONE / 10, ONE / 5);
    f.core.write(&w, &id, &(1_000 * ONE), &h); // width 0.1 -> 100 USDC
    f.settle_at("XLM", id, 15 * ONE / 100); // pays 0.05 per option
    assert_eq!(f.core.settle_short(&w, &id), 50 * ONE);
    assert_eq!(f.core.totals(&id).collateral, 50 * ONE);
    assert_eq!(f.core.redeem(&h, &id), 50 * ONE - 5 * ONE / 100);
    assert_eq!(f.core.totals(&id).collateral, 0);
}

#[test]
fn manual_settlement_only_after_grace() {
    let f = Fixture::new();
    let id = f.series("XLM", OptionKind::Call, ONE / 4, 0);
    f.warp(EXPIRY);
    // No oracle record for the expiry bucket.
    assert_eq!(f.core.try_settle_series(&id), Err(Ok(Error::PriceUnavailable.into())));
    assert_eq!(f.core.try_set_settlement_price(&id, &ONE), Err(Ok(Error::GraceNotElapsed.into())));
    f.warp(EXPIRY + MANUAL_SETTLEMENT_GRACE);
    assert_eq!(f.core.try_set_settlement_price(&id, &0), Err(Ok(Error::InvalidPrice.into())));
    let st = f.core.set_settlement_price(&id, &ONE);
    assert!(st.manual);
    assert_eq!(f.core.try_set_settlement_price(&id, &ONE), Err(Ok(Error::AlreadySettled.into())));
}

#[test]
fn settlement_uses_expiry_bucket_not_latest_price() {
    let f = Fixture::new();
    let id = f.series("XLM", OptionKind::Call, ONE / 4, 0);
    f.warp(EXPIRY);
    f.set_price("XLM", ONE / 2);
    f.warp(EXPIRY + 600);
    f.set_price("XLM", 10 * ONE); // later move must not affect settlement
    assert_eq!(f.core.settle_series(&id).price, ONE / 2);
}

#[test]
fn close_after_settlement_is_rejected() {
    let f = Fixture::new();
    let w = f.user();
    f.fund(&f.usdc, &w, 10 * ONE);
    let id = f.series("XLM", OptionKind::Put, ONE / 5, 0);
    f.core.write(&w, &id, &(10 * ONE), &w);
    f.settle_at("XLM", id, ONE);
    assert_eq!(f.core.try_close(&w, &id, &ONE), Err(Ok(Error::AlreadySettled.into())));
}

/// Many writers and holders with awkward sizes: after everyone exits the
/// core holds no less than zero and at most a few stroops of rounding dust.
#[test]
fn solvency_with_many_participants() {
    let f = Fixture::new();
    let id = f.series("XLM", OptionKind::Put, 3 * ONE / 7, 0);
    let mut writers = soroban_sdk::Vec::new(&f.env);
    let mut holders = soroban_sdk::Vec::new(&f.env);
    for i in 1..=12i128 {
        let (w, h) = (f.user(), f.user());
        f.fund(&f.usdc, &w, 1_000_000 * ONE);
        f.core.write(&w, &id, &(i * 1_234_567 + 7), &h);
        writers.push_back(w);
        holders.push_back(h);
    }
    f.settle_at("XLM", id, ONE / 7);
    for h in holders.iter() {
        f.core.redeem(&h, &id);
    }
    for w in writers.iter() {
        f.core.settle_short(&w, &id);
    }
    let dust = f.usdc.balance(&f.core.address);
    assert!((0..=24).contains(&dust), "dust = {dust}");
    assert_eq!(f.core.totals(&id).collateral, dust);
}

#[test]
fn listed_series_keep_their_oracle() {
    use mock_oracle::{MockOracle, MockOracleClient};
    use kairos_shared::types::Asset;
    let f = Fixture::new();
    let id = f.series("XLM", OptionKind::Call, ONE / 4, 0);
    // The admin points XLM at a different oracle after listing...
    let other = MockOracleClient::new(&f.env, &f.env.register(MockOracle, (f.admin.clone(), 14u32, 300u32)));
    let mut cfg = f.core.underlyings().get(0).unwrap();
    cfg.oracle = other.address.clone();
    f.core.set_underlying(&cfg);
    f.warp(EXPIRY);
    other.set_price(&Asset::Other(f.sym("XLM")), &(100 * ONE * 10_000_000), &EXPIRY);
    f.set_price("XLM", ONE / 2);
    // ...but the series still settles against the oracle it was listed with.
    assert_eq!(f.core.price_source(&id).oracle, f.oracle.address);
    assert_eq!(f.core.settle_series(&id).price, ONE / 2);
}

#[test]
fn manual_price_refused_once_the_oracle_has_one() {
    let f = Fixture::new();
    let id = f.series("XLM", OptionKind::Call, ONE / 4, 0);
    f.warp(EXPIRY);
    f.set_price("XLM", ONE / 2); // the expiry record exists, but nobody settled
    f.warp(EXPIRY + MANUAL_SETTLEMENT_GRACE);
    f.set_price("XLM", ONE); // keep spot fresh; irrelevant to settlement
    assert_eq!(f.core.try_set_settlement_price(&id, &(9 * ONE)), Err(Ok(Error::OraclePriceAvailable.into())));
    assert_eq!(f.core.settle_series(&id).price, ONE / 2);
}
