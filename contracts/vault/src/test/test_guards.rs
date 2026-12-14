use kairos_shared::types::OptionKind;
use soroban_sdk::testutils::Ledger;

use super::setup::{Fixture, DAY, EXPIRY, ONE, T0};
use crate::Error;

fn funded() -> Fixture {
    let f = Fixture::new();
    let a = f.depositor(1_000 * ONE);
    f.vault.deposit(&a, &(1_000 * ONE));
    f
}

#[test]
fn rejects_strike_too_close_to_spot() {
    let f = funded();
    let near = f.series(OptionKind::Call, 26 * ONE / 100, EXPIRY); // 4% OTM < 5%
    let q = f.bid(near, 1_000 * ONE, 10 * ONE, &f.xlm.address);
    assert_eq!(f.vault.try_roll(&near, &q), Err(Ok(Error::NotOutOfTheMoney.into())));
}

#[test]
fn rejects_wrong_kind_and_expiry_window() {
    let f = funded();
    let put = f.series(OptionKind::Put, ONE / 5, EXPIRY);
    let q = f.bid(put, 1_000 * ONE, 10 * ONE, &f.xlm.address);
    assert_eq!(f.vault.try_roll(&put, &q), Err(Ok(Error::WrongSeries.into())));

    let soon = f.series(OptionKind::Call, 3 * ONE / 10, T0 + DAY / 2);
    let q = f.bid(soon, 1_000 * ONE, 10 * ONE, &f.xlm.address);
    assert_eq!(f.vault.try_roll(&soon, &q), Err(Ok(Error::ExpiryOutOfRange.into())));

    let far = f.series(OptionKind::Call, 3 * ONE / 10, T0 + 30 * DAY);
    let q = f.bid(far, 1_000 * ONE, 10 * ONE, &f.xlm.address);
    assert_eq!(f.vault.try_roll(&far, &q), Err(Ok(Error::ExpiryOutOfRange.into())));
}

#[test]
fn rejects_bad_quotes() {
    let f = funded();
    let call = f.series(OptionKind::Call, 3 * ONE / 10, EXPIRY);
    let err = |e: Error| Err(Ok(e.into()));
    // Wrong size.
    let q = f.bid(call, 999 * ONE, 10 * ONE, &f.xlm.address);
    assert_eq!(f.vault.try_roll(&call, &q), err(Error::InvalidQuote));
    // Premium in the wrong token.
    let q = f.bid(call, 1_000 * ONE, 10 * ONE, &f.usdc.address);
    assert_eq!(f.vault.try_roll(&call, &q), err(Error::InvalidQuote));
    // Vault would pay instead of receive.
    let q = f.bid(call, 1_000 * ONE, -10 * ONE, &f.xlm.address);
    assert_eq!(f.vault.try_roll(&call, &q), err(Error::InvalidQuote));
    // Below 5 bps of collateral (0.5 XLM on 1000).
    let q = f.bid(call, 1_000 * ONE, 4 * ONE / 10, &f.xlm.address);
    assert_eq!(f.vault.try_roll(&call, &q), err(Error::PremiumTooLow));
}

#[test]
fn rejects_stale_oracle_and_empty_vault() {
    let f = Fixture::new();
    let call = f.series(OptionKind::Call, 3 * ONE / 10, EXPIRY);
    let q = f.bid(call, 0, 10 * ONE, &f.xlm.address);
    assert_eq!(f.vault.try_roll(&call, &q), Err(Ok(Error::NothingToDeploy.into())));

    let a = f.depositor(1_000 * ONE);
    f.vault.deposit(&a, &(1_000 * ONE));
    f.env.ledger().set_timestamp(T0 + 3_600);
    let q = f.bid(call, 1_000 * ONE, 10 * ONE, &f.xlm.address);
    assert!(f.vault.try_roll(&call, &q).is_err()); // core: StalePrice
}

#[test]
fn settle_requires_round() {
    let f = funded();
    assert_eq!(f.vault.try_settle_round(), Err(Ok(Error::NoRound.into())));
}
