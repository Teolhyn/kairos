use kairos_shared::types::OptionKind;

use super::setup::{Fixture, EXPIRY, ONE, T0};
use crate::{types::UnderlyingConfig, Error};

#[test]
fn creates_series_with_correct_collateral_token() {
    let f = Fixture::new();
    let call = f.series("XLM", OptionKind::Call, ONE / 4, 0);
    let put = f.series("XLM", OptionKind::Put, ONE / 4, 0);
    let cs = f.series("BTC", OptionKind::CallSpread, 100_000 * ONE, 110_000 * ONE);
    assert_eq!((call, put, cs), (1, 2, 3));
    assert_eq!(f.core.get_series(&call).collateral_token, f.xlm.address);
    assert_eq!(f.core.get_series(&put).collateral_token, f.usdc.address);
    assert_eq!(f.core.get_series(&cs).collateral_token, f.usdc.address);
    assert_eq!(f.core.series_count(), 3);
}

#[test]
fn rejects_invalid_listings() {
    let f = Fixture::new();
    let xlm = f.sym("XLM");
    let a = &f.admin;
    let err = |e: Error| Err(Ok(e.into()));
    assert_eq!(f.core.try_create_series(a, &xlm, &OptionKind::Call, &0, &0, &EXPIRY), err(Error::InvalidStrikes));
    assert_eq!(
        f.core.try_create_series(a, &xlm, &OptionKind::PutSpread, &ONE, &ONE, &EXPIRY),
        err(Error::InvalidStrikes)
    );
    assert_eq!(f.core.try_create_series(a, &xlm, &OptionKind::Call, &ONE, &0, &T0), err(Error::InvalidExpiry));
    assert_eq!(
        f.core.try_create_series(a, &xlm, &OptionKind::Call, &ONE, &0, &(T0 + 400 * 86_400)),
        err(Error::InvalidExpiry)
    );
    assert_eq!(
        f.core.try_create_series(a, &f.sym("DOGE"), &OptionKind::Call, &ONE, &0, &EXPIRY),
        err(Error::UnderlyingNotFound)
    );
    f.core.create_series(a, &xlm, &OptionKind::Call, &ONE, &0, &EXPIRY);
    assert_eq!(f.core.try_create_series(a, &xlm, &OptionKind::Call, &ONE, &0, &EXPIRY), err(Error::SeriesExists));
}

#[test]
fn disabled_underlying_cannot_list() {
    let f = Fixture::new();
    let mut cfg: UnderlyingConfig = f.core.underlyings().get(0).unwrap();
    cfg.enabled = false;
    f.core.set_underlying(&cfg);
    assert_eq!(
        f.core.try_create_series(&f.admin, &cfg.symbol, &OptionKind::Call, &ONE, &0, &EXPIRY),
        Err(Ok(Error::UnderlyingDisabled.into()))
    );
}

#[test]
fn list_series_pages() {
    let f = Fixture::new();
    for k in 1..=5 {
        f.series("XLM", OptionKind::Put, k * ONE / 10, 0);
    }
    let page = f.core.list_series(&2, &2);
    assert_eq!(page.len(), 2);
    assert_eq!(page.get(0).unwrap().id, 2);
    assert_eq!(page.get(1).unwrap().id, 3);
    assert_eq!(f.core.list_series(&0, &100).len(), 5);
    assert_eq!(f.core.list_series(&6, &10).len(), 0);
}

#[test]
fn spot_reads_oracle_and_rejects_stale() {
    let f = Fixture::new();
    assert_eq!(f.core.spot(&f.sym("BTC")), 100_000 * ONE);
    f.warp(T0 + 3_600);
    assert_eq!(f.core.try_spot(&f.sym("BTC")), Err(Ok(Error::StalePrice.into())));
}

#[test]
fn batch_listing_skips_duplicates() {
    use crate::SeriesSpec;
    let f = Fixture::new();
    let spec = |k: i128| SeriesSpec { underlying: f.sym("XLM"), kind: OptionKind::Put, strike: k, strike2: 0, expiry: EXPIRY };
    let first = f.core.create_series_batch(&f.admin, &soroban_sdk::vec![&f.env, spec(ONE), spec(2 * ONE)]);
    assert_eq!(first, soroban_sdk::vec![&f.env, 1, 2]);
    let again = f.core.create_series_batch(&f.admin, &soroban_sdk::vec![&f.env, spec(2 * ONE), spec(3 * ONE)]);
    assert_eq!(again, soroban_sdk::vec![&f.env, 2, 3]);
    assert_eq!(f.core.series_count(), 3);
    let bad = SeriesSpec { strike: 0, ..spec(ONE) };
    assert_eq!(
        f.core.try_create_series_batch(&f.admin, &soroban_sdk::vec![&f.env, bad]),
        Err(Ok(Error::InvalidStrikes.into()))
    );
}

#[test]
fn expiry_must_sit_on_an_oracle_record() {
    let f = Fixture::new();
    // The mock oracle has 300s records; EXPIRY is aligned, EXPIRY + 60 is not.
    assert_eq!(
        f.core.try_create_series(&f.admin, &f.sym("XLM"), &OptionKind::Call, &ONE, &0, &(EXPIRY + 60)),
        Err(Ok(Error::InvalidExpiry.into()))
    );
}

#[test]
fn unusable_underlyings_are_rejected() {
    let f = Fixture::new();
    let good: UnderlyingConfig = f.core.underlyings().get(0).unwrap();
    let bad_age = UnderlyingConfig { max_price_age: 0, ..good.clone() };
    assert_eq!(f.core.try_set_underlying(&bad_age), Err(Ok(Error::InvalidUnderlying.into())));
    // The core itself is no oracle and no token.
    let bad_oracle = UnderlyingConfig { oracle: f.core.address.clone(), ..good.clone() };
    assert_eq!(f.core.try_set_underlying(&bad_oracle), Err(Ok(Error::InvalidUnderlying.into())));
    let bad_token = UnderlyingConfig { token: f.core.address.clone(), ..good };
    assert_eq!(f.core.try_set_underlying(&bad_token), Err(Ok(Error::InvalidUnderlying.into())));
}
