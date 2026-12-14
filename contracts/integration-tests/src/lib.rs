//! A full Kairos deployment in one `Env`, shared by the end-to-end tests.
extern crate std;

use kairos_shared::{
    types::{Asset, OptionKind},
    SCALE,
};
use mock_oracle::{MockOracle, MockOracleClient};
use options_core::{OptionsCore, OptionsCoreClient, UnderlyingConfig};
use orderbook::{OrderBook, OrderBookClient};
use rfq::{Rfq, RfqClient};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, Env, String, Symbol,
};
use vault::{OptionVault, OptionVaultClient, VaultParams};

pub const ONE: i128 = SCALE;
pub const T0: u64 = 1_700_000_100;
pub const DAY: u64 = 86_400;
pub const EXPIRY: u64 = T0 + 7 * DAY - (T0 + 7 * DAY) % 300;

pub struct Venue {
    pub env: Env,
    pub admin: Address,
    pub keeper: Address,
    pub treasury: Address,
    pub oracle: MockOracleClient<'static>,
    pub core: OptionsCoreClient<'static>,
    pub book: OrderBookClient<'static>,
    pub rfq: RfqClient<'static>,
    pub cc_vault: OptionVaultClient<'static>,
    pub usdc: TokenClient<'static>,
    pub xlm: TokenClient<'static>,
    pub btc: TokenClient<'static>,
}

impl Venue {
    pub fn deploy() -> Self {
        let env = Env::default();
        env.mock_all_auths_allowing_non_root_auth();
        env.cost_estimate().budget().reset_unlimited();
        env.ledger().set_timestamp(T0);
        let admin = Address::generate(&env);
        let keeper = Address::generate(&env);
        let treasury = Address::generate(&env);
        let issuer = Address::generate(&env);
        let sac = |e: &Env| TokenClient::new(e, &e.register_stellar_asset_contract_v2(issuer.clone()).address());
        let (usdc, xlm, btc) = (sac(&env), sac(&env), sac(&env));

        let oracle = MockOracleClient::new(&env, &env.register(MockOracle, (admin.clone(), 14u32, 300u32)));
        let core = OptionsCoreClient::new(
            &env,
            &env.register(OptionsCore, (admin.clone(), usdc.address.clone(), treasury.clone())),
        );
        for (s, t) in [("XLM", &xlm), ("BTC", &btc)] {
            let sym = Symbol::new(&env, s);
            core.set_underlying(&UnderlyingConfig {
                symbol: sym.clone(),
                token: t.address.clone(),
                oracle: oracle.address.clone(),
                oracle_asset: Asset::Other(sym),
                max_price_age: 900,
                enabled: true,
            });
        }
        core.set_lister(&keeper, &true);
        let book = OrderBookClient::new(&env, &env.register(OrderBook, (admin.clone(), core.address.clone())));
        let rfq = RfqClient::new(&env, &env.register(Rfq, (admin.clone(), core.address.clone())));
        rfq.set_premium_token(&xlm.address, &true);
        let cc_vault = OptionVaultClient::new(
            &env,
            &env.register(
                OptionVault,
                (
                    admin.clone(),
                    keeper.clone(),
                    core.address.clone(),
                    rfq.address.clone(),
                    String::from_str(&env, "XLM Covered Call"),
                    Symbol::new(&env, "XLM"),
                    OptionKind::Call,
                    xlm.address.clone(),
                    VaultParams {
                        min_otm_bps: 500,
                        min_expiry_secs: DAY,
                        max_expiry_secs: 8 * DAY,
                        min_premium_bps: 5,
                        deposit_cap: 10_000_000 * ONE,
                    },
                ),
            ),
        );
        let v = Venue { env, admin, keeper, treasury, oracle, core, book, rfq, cc_vault, usdc, xlm, btc };
        v.set_price("XLM", ONE / 4);
        v.set_price("BTC", 100_000 * ONE);
        v
    }

    pub fn sym(&self, s: &str) -> Symbol {
        Symbol::new(&self.env, s)
    }

    pub fn set_price(&self, s: &str, price: i128) {
        let ts = self.env.ledger().timestamp();
        self.oracle.set_price(&Asset::Other(self.sym(s)), &(price * 10_000_000), &ts);
    }

    pub fn warp(&self, ts: u64) {
        self.env.ledger().set_timestamp(ts);
    }

    /// A fresh account holding `usdc`, `xlm` and `btc` (whole units).
    pub fn account(&self, usdc: i128, xlm: i128, btc: i128) -> Address {
        let a = Address::generate(&self.env);
        for (t, amt) in [(&self.usdc, usdc), (&self.xlm, xlm), (&self.btc, btc)] {
            if amt > 0 {
                StellarAssetClient::new(&self.env, &t.address).mint(&a, &(amt * ONE));
            }
        }
        a
    }

    pub fn list(&self, s: &str, kind: OptionKind, strike: i128, strike2: i128) -> u32 {
        self.core.create_series(&self.keeper, &self.sym(s), &kind, &strike, &strike2, &EXPIRY)
    }
}
