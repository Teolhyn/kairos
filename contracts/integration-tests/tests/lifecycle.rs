//! One week on Kairos: every venue, every settlement path, every fee.
use integration_tests::{Venue, EXPIRY, ONE};
use kairos_shared::types::{Leg, OptionKind, Quote, Side};
use orderbook::TimeInForce;
use soroban_sdk::vec;

#[test]
fn a_week_on_the_venue() {
    let v = Venue::deploy();
    let mm = v.account(1_000_000, 1_000_000, 10);
    let alice = v.account(10_000, 0, 0);
    let bob = v.account(10_000, 0, 0);
    let lp = v.account(0, 100_000, 0);

    // Listing.
    let btc_put = v.list("BTC", OptionKind::Put, 90_000 * ONE, 0);
    let btc_cs = v.list("BTC", OptionKind::CallSpread, 100_000 * ONE, 110_000 * ONE);
    let xlm_call = v.list("XLM", OptionKind::Call, 3 * ONE / 10, 0);

    // 1. Order book: the MM writes and offers 0.1 BTC puts at 1,000 USDC; alice lifts 0.05.
    v.book.sell_to_open(&mm, &btc_put, &(1_000 * ONE), &(ONE / 10), &TimeInForce::Gtc);
    let r = v.book.place_order(&alice, &btc_put, &Side::Buy, &(1_000 * ONE), &(ONE / 20), &TimeInForce::Ioc);
    assert_eq!((r.filled, r.premium, r.fee), (ONE / 20, 50 * ONE, 15 * ONE / 100));

    // 2. RFQ: bob buys 1 BTC 100k/110k call spread for 3,000 USDC.
    let q = Quote {
        id: 1,
        maker: mm.clone(),
        taker: Some(bob.clone()),
        legs: vec![&v.env, Leg { series_id: btc_cs, amount: ONE, taker_buys: true, open: true }],
        premium_token: v.usdc.address.clone(),
        premium: 3_000 * ONE,
        valid_until: v.env.ledger().timestamp() + 30,
    };
    assert_eq!(v.rfq.execute(&q, &bob), 9 * ONE);

    // 3. Vault: the LP deposits 100k XLM; the keeper sells 20% OTM calls to the MM for 500 XLM.
    v.cc_vault.deposit(&lp, &(100_000 * ONE));
    let bid = Quote {
        id: 2,
        maker: mm.clone(),
        taker: Some(v.cc_vault.address.clone()),
        legs: vec![&v.env, Leg { series_id: xlm_call, amount: 100_000 * ONE, taker_buys: false, open: true }],
        premium_token: v.xlm.address.clone(),
        premium: -500 * ONE,
        valid_until: v.env.ledger().timestamp() + 30,
    };
    let round = v.cc_vault.roll(&xlm_call, &bid);
    // 500 - 1.5 RFQ fee = 498.5; minus 10% performance fee = 448.65.
    assert_eq!(round.premium, 44_865 * ONE / 100);

    // Expiry: BTC 105k (put OTM, spread half ITM), XLM 0.20 (call OTM).
    v.warp(EXPIRY);
    v.set_price("BTC", 105_000 * ONE);
    v.set_price("XLM", ONE / 5);
    for id in [btc_put, btc_cs] {
        v.core.settle_series(&id);
    }
    let result = v.cc_vault.settle_round(); // settles xlm_call itself
    assert_eq!(result.loss, 0);
    v.book.purge_expired(&btc_put, &10);

    // Holders redeem, writers settle.
    assert_eq!(v.core.redeem(&alice, &btc_put), 0);
    let spread_payout = v.core.redeem(&bob, &btc_cs);
    assert_eq!(spread_payout, 5_000 * ONE - 5 * ONE); // 10 bps settlement fee
    assert_eq!(v.core.settle_short(&mm, &btc_put), 9_000 * ONE);
    assert_eq!(v.core.settle_short(&mm, &btc_cs), 5_000 * ONE);
    assert_eq!(v.core.redeem(&mm, &btc_put), 0); // the unsold 0.05 came back from the book
    assert_eq!(v.core.redeem(&mm, &xlm_call), 0);

    // The LP is up exactly the net premium.
    let lp_out = v.cc_vault.withdraw(&lp, &(100_000 * ONE));
    assert_eq!(lp_out, 100_000 * ONE + round.premium);

    // Treasury: book taker fee + RFQ fee (USDC) + settlement fee, and RFQ + performance fee (XLM).
    assert_eq!(v.usdc.balance(&v.treasury), 15 * ONE / 100 + 9 * ONE + 5 * ONE);
    assert_eq!(v.xlm.balance(&v.treasury), 15 * ONE / 10 + 4_985 * ONE / 100);

    // Nothing is left behind.
    for t in [&v.usdc, &v.xlm] {
        assert_eq!(t.balance(&v.core.address), 0);
        assert_eq!(t.balance(&v.book.address), 0);
        assert_eq!(t.balance(&v.rfq.address), 0);
    }
    assert_eq!(v.xlm.balance(&v.cc_vault.address), 0);
    assert_eq!(v.core.positions(&mm).len(), 0);
}

#[test]
fn vault_absorbs_an_itm_round_and_keeps_queues_fair() {
    let v = Venue::deploy();
    let mm = v.account(0, 1_000_000, 0);
    let early = v.account(0, 10_000, 0);
    let late = v.account(0, 10_000, 0);
    let call = v.list("XLM", OptionKind::Call, 3 * ONE / 10, 0);

    v.cc_vault.deposit(&early, &(10_000 * ONE));
    let bid = Quote {
        id: 9,
        maker: mm.clone(),
        taker: None,
        legs: vec![&v.env, Leg { series_id: call, amount: 10_000 * ONE, taker_buys: false, open: true }],
        premium_token: v.xlm.address.clone(),
        premium: -100 * ONE,
        valid_until: v.env.ledger().timestamp() + 30,
    };
    v.cc_vault.roll(&call, &bid);
    v.cc_vault.deposit(&late, &(10_000 * ONE)); // queued: must not share this round's loss
    v.cc_vault.withdraw(&early, &(10_000 * ONE)); // queued

    v.warp(EXPIRY);
    v.set_price("XLM", 6 * ONE / 10); // calls pay 0.5 XLM each
    let r = v.cc_vault.settle_round();
    assert_eq!(r.loss, 5_000 * ONE);

    let early_out = v.cc_vault.claim(&early);
    assert_eq!(early_out, 5_000 * ONE + r.premium);
    // `late` keeps its full 10,000 XLM.
    assert_eq!(v.cc_vault.position(&late).assets, 10_000 * ONE);
    assert_eq!(v.cc_vault.withdraw(&late, &v.cc_vault.position(&late).shares), 10_000 * ONE);
}
