extern crate std;

use kairos_shared::types::Quote;
use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, Ledger},
    vec, Address, IntoVal, Symbol,
};

use super::setup::{Fixture, ONE, T0};
use crate::{helpers::validation::MAX_QUOTE_LIFETIME, Error};

#[test]
fn taker_buys_single_leg() {
    let f = Fixture::new();
    let q = f.quote(1, f.put, 100 * ONE, 3 * ONE);
    let fee = f.rfq.execute(&q, &f.taker);
    assert_eq!(fee, 90_000); // 30 bps of 3 USDC
    assert_eq!(f.core.long_balance(&f.put, &f.taker), 100 * ONE);
    assert_eq!(f.core.short_balance(&f.put, &f.maker), 100 * ONE);
    // Maker: -20 collateral +3 premium. Taker: -3 premium -fee.
    assert_eq!(f.usdc.balance(&f.maker), 10_000 * ONE - 20 * ONE + 3 * ONE);
    assert_eq!(f.usdc.balance(&f.taker), 10_000 * ONE - 3 * ONE - 90_000);
    assert_eq!(f.usdc.balance(&f.treasury), 90_000);
    assert!(f.rfq.is_used(&f.maker, &1));
    let s = f.rfq.stats();
    assert_eq!((s.fills, s.legs, s.usdc_premium), (1, 1, 3 * ONE));
}

#[test]
fn maker_authorizes_exact_quote_and_its_collateral() {
    let f = Fixture::new();
    let q = f.quote(7, f.put, 10 * ONE, ONE);
    f.rfq.execute(&q, &f.taker);
    let auths = f.env.auths();
    let maker = auths.iter().find(|(a, _)| *a == f.maker).unwrap();
    assert_eq!(
        maker.1.function,
        AuthorizedFunction::Contract((
            f.rfq.address.clone(),
            Symbol::new(&f.env, "execute"),
            (q.clone(),).into_val(&f.env),
        ))
    );
    // The maker's tree covers writing (and the collateral pull inside it).
    let write = &maker.1.sub_invocations[0];
    assert!(matches!(&write.function, AuthorizedFunction::Contract((c, n, _)) if *c == f.core.address && *n == Symbol::new(&f.env, "write")));
    assert_eq!(write.sub_invocations.len(), 1);
    assert!(auths.iter().any(|(a, _)| *a == f.taker));
}

#[test]
fn multi_leg_strangle_settles_atomically() {
    let f = Fixture::new();
    let q = Quote {
        legs: vec![&f.env, f.leg(f.call, 50 * ONE, true), f.leg(f.put, 50 * ONE, true)],
        ..f.quote(2, f.call, 0, 2 * ONE)
    };
    f.rfq.execute(&q, &f.taker);
    assert_eq!(f.core.long_balance(&f.call, &f.taker), 50 * ONE);
    assert_eq!(f.core.long_balance(&f.put, &f.taker), 50 * ONE);
    assert_eq!(f.xlm.balance(&f.core.address), 50 * ONE);
    assert_eq!(f.usdc.balance(&f.core.address), 10 * ONE);
    assert_eq!(f.rfq.stats().legs, 2);
}

#[test]
fn taker_sells_and_receives_premium_minus_fee() {
    let f = Fixture::new();
    let mut q = f.quote(3, f.call, 100 * ONE, -5 * ONE);
    q.legs = vec![&f.env, f.leg(f.call, 100 * ONE, false)];
    q.premium_token = f.xlm.address.clone();
    assert_eq!(f.rfq.try_execute(&q, &f.taker), Err(Ok(Error::TokenNotAllowed.into())));
    f.rfq.set_premium_token(&f.xlm.address, &true);
    let fee = f.rfq.execute(&q, &f.taker);
    assert_eq!(fee, 150_000);
    // Taker wrote 100 calls (locking 100 XLM) and got 5 XLM - fee.
    assert_eq!(f.xlm.balance(&f.taker), 10_000 * ONE - 100 * ONE + 5 * ONE - 150_000);
    assert_eq!(f.xlm.balance(&f.treasury), 150_000);
    assert_eq!(f.core.long_balance(&f.call, &f.maker), 100 * ONE);
}

#[test]
fn transfer_legs_move_existing_longs() {
    let f = Fixture::new();
    f.core.write(&f.maker, &f.put, &(10 * ONE), &f.maker);
    let mut q = f.quote(4, f.put, 10 * ONE, ONE);
    q.legs = vec![&f.env, kairos_shared::types::Leg { open: false, ..f.leg(f.put, 10 * ONE, true) }];
    f.rfq.execute(&q, &f.taker);
    assert_eq!(f.core.long_balance(&f.put, &f.taker), 10 * ONE);
    assert_eq!(f.core.long_balance(&f.put, &f.maker), 0);
    assert_eq!(f.core.short_balance(&f.put, &f.maker), 10 * ONE);
}

#[test]
fn replay_and_cancel_are_blocked() {
    let f = Fixture::new();
    let q = f.quote(5, f.put, ONE, ONE / 10);
    f.rfq.execute(&q, &f.taker);
    assert_eq!(f.rfq.try_execute(&q, &f.taker), Err(Ok(Error::QuoteUsed.into())));
    f.rfq.cancel_quote(&f.maker, &6);
    let q6 = f.quote(6, f.put, ONE, ONE / 10);
    assert_eq!(f.rfq.try_execute(&q6, &f.taker), Err(Ok(Error::QuoteUsed.into())));
    assert_eq!(f.rfq.try_cancel_quote(&f.maker, &6), Err(Ok(Error::QuoteUsed.into())));
}

#[test]
fn validation_errors() {
    let f = Fixture::new();
    let err = |e: Error| Err(Ok(e.into()));
    let base = f.quote(10, f.put, ONE, ONE / 10);

    let wrong = Quote { taker: Some(Address::generate(&f.env)), ..base.clone() };
    assert_eq!(f.rfq.try_execute(&wrong, &f.taker), err(Error::WrongTaker));
    assert_eq!(f.rfq.try_execute(&base, &f.maker), err(Error::SelfTrade));
    let empty = Quote { legs: vec![&f.env], ..base.clone() };
    assert_eq!(f.rfq.try_execute(&empty, &f.taker), err(Error::InvalidLegs));
    let leg = f.leg(f.put, ONE, true);
    let five = Quote { legs: vec![&f.env, leg.clone(), leg.clone(), leg.clone(), leg.clone(), leg.clone()], ..base.clone() };
    assert_eq!(f.rfq.try_execute(&five, &f.taker), err(Error::InvalidLegs));
    let zero = Quote { legs: vec![&f.env, f.leg(f.put, 0, true)], ..base.clone() };
    assert_eq!(f.rfq.try_execute(&zero, &f.taker), err(Error::InvalidAmount));
    let long = Quote { valid_until: T0 + MAX_QUOTE_LIFETIME + 1, ..base.clone() };
    assert_eq!(f.rfq.try_execute(&long, &f.taker), err(Error::QuoteTooLong));

    f.core.pause(&f.admin);
    assert_eq!(f.rfq.try_execute(&base, &f.taker), err(Error::Paused));
    f.core.unpause();

    f.env.ledger().set_timestamp(T0 + 61);
    assert_eq!(f.rfq.try_execute(&base, &f.taker), err(Error::QuoteExpired));
}

#[test]
fn premium_token_allowlist_admin() {
    let f = Fixture::new();
    assert_eq!(f.rfq.premium_tokens().len(), 1);
    f.rfq.set_premium_token(&f.xlm.address, &true);
    f.rfq.set_premium_token(&f.xlm.address, &true);
    assert_eq!(f.rfq.premium_tokens().len(), 2);
    f.rfq.set_premium_token(&f.xlm.address, &false);
    assert_eq!(f.rfq.premium_tokens().len(), 1);
}

#[test]
fn cancellation_outlives_the_fill_nonce() {
    let f = Fixture::new();
    f.rfq.cancel_quote(&f.maker, &7);
    // Long after a fill nonce would have expired, the cancellation still holds.
    f.env.ledger().with_mut(|l| {
        l.sequence_number += 30 * 17_280;
        l.timestamp += 30 * 86_400 - 86_400;
    });
    assert!(f.rfq.is_used(&f.maker, &7));
}
