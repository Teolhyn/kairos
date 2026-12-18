//! Balances live in one `Holding` entry per account and series; series listed
//! before `migrate_holdings` keep the legacy per-field entries.
use kairos_shared::types::OptionKind;

use super::setup::{Fixture, ONE};
use crate::{storage::DataKey, Error};

fn has(f: &Fixture, key: &DataKey) -> bool {
    f.env.as_contract(&f.core.address, || f.env.storage().persistent().has(key))
}

#[test]
fn one_entry_per_account_and_series() {
    let f = Fixture::new();
    let (w, buyer) = (f.user(), f.user());
    f.fund(&f.usdc, &w, 100_000 * ONE);
    let put = f.series("BTC", OptionKind::Put, 90_000 * ONE, 0);
    f.core.write(&w, &put, &ONE, &buyer);

    assert!(has(&f, &DataKey::Holding(put, w.clone())));
    assert!(has(&f, &DataKey::Holding(put, buyer.clone())));
    for legacy in [DataKey::Long(put, buyer.clone()), DataKey::Short(put, w.clone()), DataKey::WriterCollateral(put, w.clone())] {
        assert!(!has(&f, &legacy));
    }
    let p = f.core.positions(&w).get(0).unwrap();
    assert_eq!((p.long, p.short, p.collateral), (0, ONE, 90_000 * ONE));

    // Closing out removes the entry entirely.
    f.core.transfer(&buyer, &w, &put, &ONE);
    f.core.close(&w, &put, &ONE);
    assert!(!has(&f, &DataKey::Holding(put, w.clone())));
    assert!(!has(&f, &DataKey::Holding(put, buyer)));
    assert_eq!(f.usdc.balance(&w), 100_000 * ONE);
}

#[test]
fn legacy_series_keep_their_entries_after_migration() {
    let f = Fixture::new();
    let (w, buyer) = (f.user(), f.user());
    f.fund(&f.usdc, &w, 500_000 * ONE);
    let old = f.series("BTC", OptionKind::Put, 90_000 * ONE, 0);

    // Simulate a core upgraded from before holdings: no cutoff yet, balances
    // in the legacy entries.
    f.env.as_contract(&f.core.address, || {
        f.env.storage().instance().remove(&DataKey::HoldingsFrom);
        let s = f.env.storage().persistent();
        s.set(&DataKey::Long(old, buyer.clone()), &ONE);
        s.set(&DataKey::Short(old, w.clone()), &ONE);
        s.set(&DataKey::WriterCollateral(old, w.clone()), &(90_000 * ONE));
    });
    // Before migrating, everything (even a new series) uses legacy entries.
    let pre = f.series("BTC", OptionKind::Put, 85_000 * ONE, 0);
    f.core.write(&w, &pre, &ONE, &buyer);
    assert!(has(&f, &DataKey::Long(pre, buyer.clone())));
    assert_eq!(f.core.migrate_holdings(), pre + 1);
    assert_eq!(f.core.long_balance(&pre, &buyer), ONE);
    assert_eq!(f.core.try_migrate_holdings(), Err(Ok(Error::AlreadyMigrated.into())));

    // The legacy balances are read and updated in place.
    assert_eq!(f.core.long_balance(&old, &buyer), ONE);
    assert_eq!(f.core.writer_collateral(&old, &w), 90_000 * ONE);
    f.core.write(&w, &old, &ONE, &buyer);
    assert_eq!(f.core.long_balance(&old, &buyer), 2 * ONE);
    assert!(!has(&f, &DataKey::Holding(old, buyer.clone())));

    // New series use holdings.
    let new = f.series("BTC", OptionKind::Put, 80_000 * ONE, 0);
    f.core.write(&w, &new, &ONE, &buyer);
    assert!(has(&f, &DataKey::Holding(new, buyer.clone())));
    assert!(!has(&f, &DataKey::Long(new, buyer)));
}

#[test]
fn smart_wallets_of_approved_code_are_indexed() {
    let f = Fixture::new();
    let w = f.user();
    f.fund(&f.usdc, &w, 200_000 * ONE);
    let put = f.series("BTC", OptionKind::Put, 90_000 * ONE, 0);
    // Any contract stands in for a smart wallet: what matters is its code.
    let wallet = f.oracle.address.clone();
    let code = match wallet.executable() {
        Some(soroban_sdk::Executable::Wasm(hash)) => hash,
        _ => panic!("expected a wasm contract"),
    };

    f.core.write(&w, &put, &ONE, &wallet);
    assert_eq!(f.core.positions(&wallet).len(), 0);

    f.core.set_account_code(&code, &true);
    assert!(f.core.is_account_code(&code));
    f.core.write(&w, &put, &ONE, &wallet);
    let p = f.core.positions(&wallet).get(0).unwrap();
    assert_eq!((p.series_id, p.long), (put, 2 * ONE));

    f.core.set_account_code(&code, &false);
    assert!(!f.core.is_account_code(&code));
}
