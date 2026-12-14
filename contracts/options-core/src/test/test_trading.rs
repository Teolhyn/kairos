extern crate std;

use kairos_shared::types::OptionKind;
use soroban_sdk::{
    testutils::{AuthorizedFunction, AuthorizedInvocation},
    IntoVal, Symbol,
};

use super::setup::{Fixture, EXPIRY, ONE};
use crate::Error;

#[test]
fn write_locks_collateral_per_kind() {
    let f = Fixture::new();
    let w = f.user();
    let buyer = f.user();
    f.fund(&f.usdc, &w, 1_000_000 * ONE);
    f.fund(&f.xlm, &w, 1_000 * ONE);

    let call = f.series("XLM", OptionKind::Call, ONE / 4, 0);
    assert_eq!(f.core.write(&w, &call, &(100 * ONE), &buyer), 100 * ONE);
    assert_eq!(f.xlm.balance(&f.core.address), 100 * ONE);

    let put = f.series("BTC", OptionKind::Put, 90_000 * ONE, 0);
    assert_eq!(f.core.write(&w, &put, &(ONE / 2), &buyer), 45_000 * ONE);

    let spread = f.series("BTC", OptionKind::CallSpread, 100_000 * ONE, 105_000 * ONE);
    assert_eq!(f.core.write(&w, &spread, &(2 * ONE), &buyer), 10_000 * ONE);
    assert_eq!(f.usdc.balance(&f.core.address), 55_000 * ONE);

    assert_eq!(f.core.long_balance(&call, &buyer), 100 * ONE);
    assert_eq!(f.core.short_balance(&call, &w), 100 * ONE);
    assert_eq!(f.core.long_balance(&call, &w), 0);
    let t = f.core.totals(&put);
    assert_eq!((t.long, t.short, t.collateral), (ONE / 2, ONE / 2, 45_000 * ONE));
    assert_eq!(f.core.positions(&buyer).len(), 3);
    assert_eq!(f.core.positions(&w).len(), 3);
}

#[test]
fn write_requires_writer_auth_including_collateral_pull() {
    let f = Fixture::new();
    let w = f.user();
    f.fund(&f.usdc, &w, 10 * ONE);
    let put = f.series("XLM", OptionKind::Put, ONE / 5, 0);
    f.core.write(&w, &put, &(10 * ONE), &w);
    let auths = f.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(
        auths[0],
        (
            w.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    f.core.address.clone(),
                    Symbol::new(&f.env, "write"),
                    (w.clone(), put, 10 * ONE, w.clone()).into_val(&f.env),
                )),
                sub_invocations: std::vec![AuthorizedInvocation {
                    function: AuthorizedFunction::Contract((
                        f.usdc.address.clone(),
                        Symbol::new(&f.env, "transfer"),
                        (w.clone(), f.core.address.clone(), 2 * ONE).into_val(&f.env),
                    )),
                    sub_invocations: std::vec![],
                }],
            }
        )
    );
}

#[test]
fn write_validation() {
    let f = Fixture::new();
    let w = f.user();
    f.fund(&f.usdc, &w, 10 * ONE);
    let put = f.series("XLM", OptionKind::Put, ONE / 5, 0);
    assert_eq!(f.core.try_write(&w, &put, &0, &w), Err(Ok(Error::InvalidAmount.into())));
    assert_eq!(f.core.try_write(&w, &99, &ONE, &w), Err(Ok(Error::SeriesNotFound.into())));
    // Not enough USDC for collateral: the token transfer fails.
    assert!(f.core.try_write(&w, &put, &(100 * ONE), &w).is_err());
    f.warp(EXPIRY);
    assert_eq!(f.core.try_write(&w, &put, &ONE, &w), Err(Ok(Error::Expired.into())));
}

#[test]
fn transfer_moves_longs_and_index() {
    let f = Fixture::new();
    let (w, a, b) = (f.user(), f.user(), f.user());
    f.fund(&f.usdc, &w, 10 * ONE);
    let put = f.series("XLM", OptionKind::Put, ONE / 5, 0);
    f.core.write(&w, &put, &(10 * ONE), &a);
    f.core.transfer(&a, &b, &put, &(4 * ONE));
    assert_eq!(f.core.long_balance(&put, &a), 6 * ONE);
    assert_eq!(f.core.long_balance(&put, &b), 4 * ONE);
    f.core.transfer(&a, &b, &put, &(6 * ONE));
    assert_eq!(f.core.positions(&a).len(), 0);
    assert_eq!(f.core.positions(&b).get(0).unwrap().long, 10 * ONE);

    assert_eq!(f.core.try_transfer(&a, &b, &put, &ONE), Err(Ok(Error::InsufficientLong.into())));
    assert_eq!(f.core.try_transfer(&b, &b, &put, &ONE), Err(Ok(Error::SelfTransfer.into())));
    assert_eq!(f.core.try_transfer(&b, &a, &put, &-1), Err(Ok(Error::InvalidAmount.into())));
}

#[test]
fn close_releases_pro_rata_collateral() {
    let f = Fixture::new();
    let w = f.user();
    f.fund(&f.usdc, &w, 1_000 * ONE);
    let put = f.series("XLM", OptionKind::Put, ONE / 3, 0); // K = 0.3333333
    let locked = f.core.write(&w, &put, &(9 * ONE), &w);
    assert_eq!(locked, 29_999_997);
    // A third of the position releases a third of the collateral, rounded down.
    assert_eq!(f.core.close(&w, &put, &(3 * ONE)), 9_999_999);
    assert_eq!(f.core.writer_collateral(&put, &w), 19_999_998);
    assert_eq!(f.core.close(&w, &put, &(6 * ONE)), 19_999_998);
    assert_eq!(f.usdc.balance(&w), 1_000 * ONE);
    assert_eq!(f.core.totals(&put).collateral, 0);
    assert_eq!(f.core.positions(&w).len(), 0);
}

#[test]
fn close_needs_both_legs() {
    let f = Fixture::new();
    let (w, b) = (f.user(), f.user());
    f.fund(&f.usdc, &w, 10 * ONE);
    let put = f.series("XLM", OptionKind::Put, ONE / 5, 0);
    f.core.write(&w, &put, &(10 * ONE), &b);
    assert_eq!(f.core.try_close(&w, &put, &ONE), Err(Ok(Error::InsufficientLong.into())));
    assert_eq!(f.core.try_close(&b, &put, &ONE), Err(Ok(Error::InsufficientShort.into())));
}
