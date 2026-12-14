extern crate std;

use kairos_shared::types::Asset;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    Address, Env, Symbol,
};

use crate::{Error, MockOracle, MockOracleClient};

fn setup() -> (Env, MockOracleClient<'static>) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000_000);
    let admin = Address::generate(&env);
    let id = env.register(MockOracle, (admin, 14u32, 300u32));
    let client = MockOracleClient::new(&env, &id);
    (env, client)
}

#[test]
fn stores_by_resolution_bucket() {
    let (env, o) = setup();
    let btc = Asset::Other(Symbol::new(&env, "BTC"));
    o.set_price(&btc, &100, &999_999);
    let last = o.lastprice(&btc).unwrap();
    assert_eq!(last.timestamp, 999_900);
    // Any timestamp inside the bucket resolves to the same record.
    assert_eq!(o.price(&btc, &999_950).unwrap().price, 100);
    assert_eq!(o.price(&btc, &1_000_200), None);
    assert_eq!(o.decimals(), 14);
    assert_eq!(o.resolution(), 300);
    assert_eq!(o.assets().len(), 1);
}

#[test]
fn backfill_does_not_move_lastprice() {
    let (env, o) = setup();
    let xlm = Asset::Other(Symbol::new(&env, "XLM"));
    o.set_price(&xlm, &200, &1_000_000);
    o.set_price(&xlm, &150, &900_000);
    assert_eq!(o.lastprice(&xlm).unwrap().price, 200);
    assert_eq!(o.price(&xlm, &900_000).unwrap().price, 150);
}

#[test]
fn rejects_bad_input() {
    let (env, o) = setup();
    let eth = Asset::Other(Symbol::new(&env, "ETH"));
    assert_eq!(o.try_set_price(&eth, &0, &1), Err(Ok(Error::InvalidPrice.into())));
    assert_eq!(o.try_set_price(&eth, &1, &2_000_000), Err(Ok(Error::InvalidTimestamp.into())));
}

#[test]
fn set_price_requires_admin() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let id = env.register(MockOracle, (admin, 14u32, 300u32));
    let o = MockOracleClient::new(&env, &id);
    let eth = Asset::Other(Symbol::new(&env, "ETH"));
    assert!(o.try_set_price(&eth, &1, &0).is_err());
}
