//! Shared fixture: a core with XLM and BTC underlyings priced by a mock oracle.
extern crate std;

use kairos_shared::{
    types::{Asset, OptionKind},
    SCALE,
};
use mock_oracle::{MockOracle, MockOracleClient};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, Env, Symbol,
};

use crate::{types::UnderlyingConfig, OptionsCore, OptionsCoreClient};

pub const ONE: i128 = SCALE;
pub const T0: u64 = 1_700_000_100;
pub const WEEK: u64 = 7 * 24 * 3600;
/// An expiry aligned to the oracle's 300s buckets.
pub const EXPIRY: u64 = T0 + WEEK - (T0 + WEEK) % 300;

pub struct Fixture {
    pub env: Env,
    pub admin: Address,
    pub treasury: Address,
    pub core: OptionsCoreClient<'static>,
    pub oracle: MockOracleClient<'static>,
    pub usdc: TokenClient<'static>,
    pub xlm: TokenClient<'static>,
    pub btc: TokenClient<'static>,
}

impl Fixture {
    pub fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(T0);
        let admin = Address::generate(&env);
        let treasury = Address::generate(&env);
        let issuer = Address::generate(&env);
        let sac = |e: &Env| TokenClient::new(e, &e.register_stellar_asset_contract_v2(issuer.clone()).address());
        let (usdc, xlm, btc) = (sac(&env), sac(&env), sac(&env));

        let oracle = MockOracleClient::new(&env, &env.register(MockOracle, (admin.clone(), 14u32, 300u32)));
        let core = OptionsCoreClient::new(
            &env,
            &env.register(OptionsCore, (admin.clone(), usdc.address.clone(), treasury.clone())),
        );
        let f = Fixture { env, admin, treasury, core, oracle, usdc, xlm, btc };
        f.add_underlying("XLM", &f.xlm.address.clone());
        f.add_underlying("BTC", &f.btc.address.clone());
        f.set_price("XLM", ONE / 4); // $0.25
        f.set_price("BTC", 100_000 * ONE); // $100k
        f
    }

    pub fn sym(&self, s: &str) -> Symbol {
        Symbol::new(&self.env, s)
    }

    fn add_underlying(&self, s: &str, token: &Address) {
        self.core.set_underlying(&UnderlyingConfig {
            symbol: self.sym(s),
            token: token.clone(),
            oracle: self.oracle.address.clone(),
            oracle_asset: Asset::Other(self.sym(s)),
            max_price_age: 900,
            enabled: true,
        });
    }

    /// Sets a 7-decimal USD price at the current ledger time (oracle uses 14 decimals).
    pub fn set_price(&self, s: &str, price: i128) {
        let ts = self.env.ledger().timestamp();
        self.oracle.set_price(&Asset::Other(self.sym(s)), &(price * 10_000_000), &ts);
    }

    pub fn warp(&self, ts: u64) {
        self.env.ledger().set_timestamp(ts);
    }

    pub fn user(&self) -> Address {
        Address::generate(&self.env)
    }

    pub fn fund(&self, token: &TokenClient, who: &Address, amount: i128) {
        StellarAssetClient::new(&self.env, &token.address).mint(who, &amount);
    }

    pub fn series(&self, s: &str, kind: OptionKind, strike: i128, strike2: i128) -> u32 {
        self.core.create_series(&self.admin, &self.sym(s), &kind, &strike, &strike2, &EXPIRY)
    }

    /// Expires and settles `id` at `price`.
    pub fn settle_at(&self, s: &str, id: u32, price: i128) {
        self.warp(EXPIRY);
        self.set_price(s, price);
        self.core.settle_series(&id);
    }
}
