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
                    core.address.clone(),
                    String::from_str(&env, "XLM Covered Call"),
                    Symbol::new(&env, "XLM"),
                    OptionKind::Call,
                    xlm.address.clone(),
                    VaultParams {
                        min_otm_bps: 500,
                        max_otm_bps: 3_000,
                        min_expiry_secs: DAY,
                        max_expiry_secs: 8 * DAY,
                        start_mult_bps: 13_000,
                        floor_mult_bps: 6_000,
                        vol_mult_bps: 11_000,
                        min_vol_bps: 3_000,
                        max_vol_bps: 20_000,
                        vol_records: 20,
                        min_vol_samples: 10,
                        auction_secs: 3_600,
                        max_spot_move_bps: 200,
                        min_fill_bps: 100,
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

    /// Records `price` now, behind 20 five-minute records swinging 0.25%
    /// (about 81% realized volatility), so vaults can measure volatility.
    pub fn set_price(&self, s: &str, price: i128) {
        let ts = self.env.ledger().timestamp();
        let (asset, raw) = (Asset::Other(self.sym(s)), price * 10_000_000);
        let now = ts - ts % 300;
        for i in (1..=20u64).rev().filter(|i| now >= i * 300) {
            let p = if i % 2 == 1 { raw * 10_025 / 10_000 } else { raw };
            self.oracle.set_price(&asset, &p, &(now - i * 300));
        }
        self.oracle.set_price(&asset, &raw, &ts);
    }

    pub fn warp(&self, ts: u64) {
        self.env.ledger().set_timestamp(ts);
    }

    /// Buys `amount` from the vault's live auction at its current price.
    /// Returns (cost paid to the vault, taker fee, performance fee).
    pub fn buy_from_vault(&self, buyer: &Address, amount: i128) -> (i128, i128, i128) {
        let price = self.cc_vault.auction().unwrap().price;
        let cost = self.cc_vault.buy(buyer, &amount, &price);
        let fees = self.core.fees();
        let fee = kairos_shared::math::fee(cost, fees.taker_bps).unwrap();
        let perf = kairos_shared::math::fee(cost, fees.vault_performance_bps).unwrap();
        (cost, fee, perf)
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
