extern crate std;

use kairos_shared::types::{FeeConfig, OptionKind};
use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, AuthorizedInvocation},
    Address, IntoVal, Symbol,
};

use super::setup::{Fixture, EXPIRY, ONE};
use crate::Error;

#[test]
fn constructor_sets_default_fees() {
    let f = Fixture::new();
    let fees = f.core.fees();
    assert_eq!(fees.treasury, f.treasury);
    assert_eq!((fees.taker_bps, fees.settlement_bps, fees.vault_performance_bps), (30, 10, 1_000));
    assert_eq!(f.core.admin(), f.admin);
    assert_eq!(f.core.underlyings().len(), 2);
}

#[test]
fn two_step_admin_transfer() {
    let f = Fixture::new();
    let next = f.user();
    assert_eq!(f.core.try_accept_admin(), Err(Ok(Error::NoPendingAdmin.into())));
    f.core.propose_admin(&next);
    assert_eq!(f.core.admin(), f.admin);
    f.core.accept_admin();
    // The proposed admin, not the old one, signed the acceptance.
    assert_eq!(f.env.auths()[0].0, next);
    assert_eq!(f.core.admin(), next);
}

#[test]
fn set_fees_is_admin_only_and_capped() {
    let f = Fixture::new();
    let fees = FeeConfig { treasury: f.treasury.clone(), taker_bps: 50, settlement_bps: 5, vault_performance_bps: 2_000 };
    f.core.set_fees(&fees);
    assert_eq!(
        f.env.auths(),
        std::vec![(
            f.admin.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    f.core.address.clone(),
                    Symbol::new(&f.env, "set_fees"),
                    (fees.clone(),).into_val(&f.env),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
    assert_eq!(f.core.fees(), fees);

    for bad in [
        FeeConfig { taker_bps: 101, ..fees.clone() },
        FeeConfig { settlement_bps: 51, ..fees.clone() },
        FeeConfig { vault_performance_bps: 3_001, ..fees.clone() },
    ] {
        assert_eq!(f.core.try_set_fees(&bad), Err(Ok(Error::FeeTooHigh.into())));
    }
}

#[test]
fn guardian_pauses_only_admin_unpauses() {
    let f = Fixture::new();
    let guardian = f.user();
    let stranger = f.user();
    f.core.set_guardian(&guardian);
    assert_eq!(f.core.try_pause(&stranger), Err(Ok(Error::Unauthorized.into())));
    f.core.pause(&guardian);
    assert!(f.core.is_paused());
    f.core.unpause();
    assert!(!f.core.is_paused());
}

#[test]
fn pause_blocks_trading_but_not_exits() {
    let f = Fixture::new();
    let id = f.series("XLM", OptionKind::Put, ONE / 5, 0);
    let w = f.user();
    f.fund(&f.usdc, &w, 100 * ONE);
    f.core.write(&w, &id, &(10 * ONE), &w);

    f.core.pause(&f.admin);
    let other = f.user();
    assert_eq!(f.core.try_write(&w, &id, &ONE, &w), Err(Ok(Error::Paused.into())));
    assert_eq!(
        f.core.try_create_series(&f.admin, &f.sym("XLM"), &OptionKind::Put, &ONE, &0, &EXPIRY),
        Err(Ok(Error::Paused.into()))
    );
    // Transfers (escrow refunds), closing and settlement still work.
    f.core.transfer(&w, &other, &id, &ONE);
    f.core.transfer(&other, &w, &id, &ONE);
    f.core.close(&w, &id, &ONE);
    f.settle_at("XLM", id, ONE / 10);
    assert!(f.core.redeem(&w, &id) > 0);
    f.core.settle_short(&w, &id);
}

#[test]
fn listers_can_list_strangers_cannot() {
    let f = Fixture::new();
    let lister = f.user();
    let stranger = Address::generate(&f.env);
    assert_eq!(
        f.core.try_create_series(&stranger, &f.sym("XLM"), &OptionKind::Call, &ONE, &0, &EXPIRY),
        Err(Ok(Error::Unauthorized.into()))
    );
    f.core.set_lister(&lister, &true);
    assert!(f.core.is_lister(&lister));
    f.core.create_series(&lister, &f.sym("XLM"), &OptionKind::Call, &ONE, &0, &EXPIRY);
    f.core.set_lister(&lister, &false);
    assert!(!f.core.is_lister(&lister));
}
