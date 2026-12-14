extern crate std;

use kairos_shared::types::{Asset, OptionKind};
use soroban_sdk::{
    testutils::{Address as _, MockAuth, MockAuthInvoke},
    token::StellarAssetClient,
    Address, IntoVal, String, Symbol,
};

use super::setup::{params, Fixture, EXPIRY, ONE};
use crate::{Error, OptionVault, OptionVaultClient};

/// Premium 100 XLM: RFQ taker fee 0.3, performance fee 10% of 99.7.
const NET_PREMIUM: i128 = 8_973 * ONE / 100;

fn open_round(f: &Fixture) -> u32 {
    let call = f.series(OptionKind::Call, 3 * ONE / 10, EXPIRY); // 20% OTM
    let amount = f.vault.info().total_assets;
    let q = f.bid(call, amount, 100 * ONE, &f.xlm.address);
    f.vault.roll(&call, &q);
    call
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
    assert_eq!(f.vault.try_withdraw(&a, &(601 * ONE)), Err(Ok(Error::InsufficientShares.into())));
}

#[test]
fn roll_sells_calls_and_books_net_premium() {
    let f = Fixture::new();
    let a = f.depositor(10_000 * ONE);
    f.vault.deposit(&a, &(10_000 * ONE));
    let call = open_round(&f);

    let info = f.vault.info();
    let round = f.vault.round().unwrap();
    assert_eq!((round.amount, round.collateral, round.premium), (10_000 * ONE, 10_000 * ONE, NET_PREMIUM));
    assert_eq!(info.total_assets, 10_000 * ONE + NET_PREMIUM);
    assert_eq!(f.core.short_balance(&call, &f.vault.address), 10_000 * ONE);
    assert_eq!(f.core.long_balance(&call, &f.maker), 10_000 * ONE);
    // Treasury: 0.3 RFQ fee + 9.97 performance fee.
    assert_eq!(f.xlm.balance(&f.treasury), 3 * ONE / 10 + 997 * ONE / 100);
    // All collateral is in the core; only premium sits in the vault.
    assert_eq!(f.xlm.balance(&f.vault.address), NET_PREMIUM);

    let q = f.bid(call, ONE, ONE, &f.xlm.address);
    assert_eq!(f.vault.try_roll(&call, &q), Err(Ok(Error::RoundActive.into())));
}

#[test]
fn otm_round_grows_share_price_and_processes_queues() {
    let f = Fixture::new();
    let (a, b) = (f.depositor(10_000 * ONE), f.depositor(5_000 * ONE));
    f.vault.deposit(&a, &(10_000 * ONE));
    open_round(&f);

    // During the round: b's deposit and a's withdrawal queue.
    assert_eq!(f.vault.deposit(&b, &(5_000 * ONE)), 0);
    assert_eq!(f.vault.withdraw(&a, &(2_000 * ONE)), 0);
    let pa = f.vault.position(&a);
    assert_eq!((pa.shares, pa.queued_shares, pa.claimable), (8_000 * ONE, 2_000 * ONE, 0));
    assert_eq!(f.vault.try_claim(&a), Err(Ok(Error::NothingToClaim.into())));
    assert_eq!(f.vault.try_settle_round(), Err(Ok(Error::RoundNotExpired.into())));

    f.finish_round(ONE / 4); // expires OTM
    let h = f.vault.history();
    assert_eq!(h.len(), 1);
    let r = h.get(0).unwrap();
    assert_eq!((r.loss, r.pps_start), (0, ONE));
    let pps = (10_000 * ONE + NET_PREMIUM) * ONE / (10_000 * ONE);
    assert_eq!(r.pps_end, pps);

    // a claims 2000 shares at the closing price.
    let claimed = f.vault.claim(&a);
    assert_eq!(claimed, 2_000 * ONE * pps / ONE);
    // b's 5000 XLM converted at the same price.
    let pb = f.vault.position(&b);
    assert_eq!(pb.pending_deposit, 0);
    assert_eq!(pb.shares, 5_000 * ONE * ONE / pps);
    // Everything is accounted for: vault balance = assets + reserved (0 after claim).
    let info = f.vault.info();
    assert_eq!(f.xlm.balance(&f.vault.address), info.total_assets + info.reserved);
    assert!(!info.round_active && f.vault.round().is_none());
}

#[test]
fn itm_round_loses_capped_upside() {
    let f = Fixture::new();
    let a = f.depositor(10_000 * ONE);
    f.vault.deposit(&a, &(10_000 * ONE));
    open_round(&f);
    // XLM rallies to 0.60: calls at 0.30 pay (0.6-0.3)/0.6 = 0.5 XLM each.
    f.finish_round(6 * ONE / 10);
    let r = f.vault.history().get(0).unwrap();
    assert_eq!(r.loss, 5_000 * ONE);
    assert_eq!(f.vault.info().total_assets, 5_000 * ONE + NET_PREMIUM);
    // The maker redeems the other side.
    assert_eq!(f.core.redeem(&f.maker, &r.series_id), 5_000 * ONE - 5 * ONE);
    assert_eq!(f.vault.withdraw(&a, &(10_000 * ONE)), 5_000 * ONE + NET_PREMIUM);
}

#[test]
fn cancel_pending_deposit() {
    let f = Fixture::new();
    let (a, b) = (f.depositor(1_000 * ONE), f.depositor(100 * ONE));
    f.vault.deposit(&a, &(1_000 * ONE));
    assert_eq!(f.vault.try_cancel_deposit(&b), Err(Ok(Error::NoPendingDeposit.into())));
    open_round(&f);
    f.vault.deposit(&b, &(100 * ONE));
    assert_eq!(f.vault.cancel_deposit(&b), 100 * ONE);
    assert_eq!(f.xlm.balance(&b), 100 * ONE);
    assert_eq!(f.vault.info().pending_deposits, 0);
}

#[test]
fn deposit_cap() {
    let f = Fixture::new();
    let a = f.depositor(2_000_000 * ONE);
    assert_eq!(f.vault.try_deposit(&a, &(1_000_001 * ONE)), Err(Ok(Error::CapExceeded.into())));
    assert_eq!(f.vault.try_deposit(&a, &0), Err(Ok(Error::InvalidAmount.into())));
}

#[test]
fn cash_secured_put_vault_sizes_by_strike() {
    let f = Fixture::new();
    let usdc_vault = OptionVaultClient::new(
        &f.env,
        &f.env.register(
            OptionVault,
            (
                f.admin.clone(),
                f.keeper.clone(),
                f.core.address.clone(),
                f.rfq.address.clone(),
                String::from_str(&f.env, "XLM Cash-Secured Put"),
                Symbol::new(&f.env, "XLM"),
                OptionKind::Put,
                f.usdc.address.clone(),
                params(),
            ),
        ),
    );
    let a = Address::generate(&f.env);
    StellarAssetClient::new(&f.env, &f.usdc.address).mint(&a, &(1_000 * ONE));
    usdc_vault.deposit(&a, &(1_000 * ONE));
    let put = f.series(OptionKind::Put, ONE / 5, EXPIRY); // 20% OTM
    let mut q = f.bid(put, 5_000 * ONE, 10 * ONE, &f.usdc.address);
    q.taker = Some(usdc_vault.address.clone());
    let round = usdc_vault.roll(&put, &q);
    assert_eq!((round.amount, round.collateral), (5_000 * ONE, 1_000 * ONE));
    // XLM crashes to 0.10: puts pay 0.10 each = 500 USDC.
    f.env.ledger_set_timestamp_and_price(EXPIRY, ONE / 10, &f);
    let r = usdc_vault.settle_round();
    assert_eq!(r.loss, 500 * ONE);
}

trait Warp {
    fn ledger_set_timestamp_and_price(&self, ts: u64, price: i128, f: &Fixture);
}

impl Warp for soroban_sdk::Env {
    fn ledger_set_timestamp_and_price(&self, ts: u64, price: i128, f: &Fixture) {
        use soroban_sdk::testutils::Ledger;
        self.ledger().set_timestamp(ts);
        f.set_price(price);
    }
}

/// Without blanket mocking: only the keeper and maker sign. The vault's own
/// authorization of the write and collateral pull comes from
/// `authorize_as_current_contract`, so this proves that path works.
#[test]
fn roll_with_real_contract_auth() {
    let f = Fixture::new();
    let a = f.depositor(1_000 * ONE);
    f.vault.deposit(&a, &(1_000 * ONE));
    let call = f.series(OptionKind::Call, 3 * ONE / 10, EXPIRY);
    let q = f.bid(call, 1_000 * ONE, 10 * ONE, &f.xlm.address);
    let fee = 3 * ONE / 100; // 30 bps of 10
    f.env.mock_auths(&[
        MockAuth {
            address: &f.keeper,
            invoke: &MockAuthInvoke {
                contract: &f.vault.address,
                fn_name: "roll",
                args: (call, q.clone()).into_val(&f.env),
                sub_invokes: &[],
            },
        },
        MockAuth {
            address: &f.maker,
            invoke: &MockAuthInvoke {
                contract: &f.rfq.address,
                fn_name: "execute",
                args: (q.clone(),).into_val(&f.env),
                sub_invokes: &[
                    MockAuthInvoke {
                        contract: &f.xlm.address,
                        fn_name: "transfer",
                        args: (f.maker.clone(), f.vault.address.clone(), 10 * ONE - fee).into_val(&f.env),
                        sub_invokes: &[],
                    },
                    MockAuthInvoke {
                        contract: &f.xlm.address,
                        fn_name: "transfer",
                        args: (f.maker.clone(), f.treasury.clone(), fee).into_val(&f.env),
                        sub_invokes: &[],
                    },
                ],
            },
        },
    ]);
    let round = f.vault.roll(&call, &q);
    assert_eq!(round.collateral, 1_000 * ONE);
    assert_eq!(f.core.short_balance(&call, &f.vault.address), 1_000 * ONE);
    let _ = Asset::Other(Symbol::new(&f.env, "XLM"));
}

