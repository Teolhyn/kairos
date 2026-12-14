extern crate std;

use kairos_shared::{
    types::{Asset, Leg, OptionKind, Quote},
    SCALE,
};
use mock_oracle::{MockOracle, MockOracleClient};
use options_core::{OptionsCore, OptionsCoreClient, UnderlyingConfig};
use rfq::{Rfq, RfqClient};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, String, Symbol,
};

use crate::{OptionVault, OptionVaultClient, VaultParams};

pub const ONE: i128 = SCALE;
pub const T0: u64 = 1_700_000_100;
pub const DAY: u64 = 86_400;
pub const EXPIRY: u64 = T0 + 7 * DAY - (T0 + 7 * DAY) % 300;

pub struct Fixture {
    pub env: Env,
    pub admin: Address,
    pub keeper: Address,
    pub treasury: Address,
    pub maker: Address,
    pub core: OptionsCoreClient<'static>,
    pub rfq: RfqClient<'static>,
    pub oracle: MockOracleClient<'static>,
    pub usdc: TokenClient<'static>,
    pub xlm: TokenClient<'static>,
    /// XLM covered-call vault.
    pub vault: OptionVaultClient<'static>,
    quote_id: core::cell::Cell<u64>,
}

pub fn params() -> VaultParams {
    VaultParams {
        min_otm_bps: 500,
        min_expiry_secs: DAY,
        max_expiry_secs: 8 * DAY,
        min_premium_bps: 5,
        deposit_cap: 1_000_000 * ONE,
    }
}

impl Fixture {
    pub fn new() -> Self {
        let env = Env::default();
        // The maker's authorization starts at `rfq.execute`, below the root
        // `vault.roll` call (non-root auth, as on-chain).
        env.mock_all_auths_allowing_non_root_auth();
        env.ledger().set_timestamp(T0);
        let admin = Address::generate(&env);
        let keeper = Address::generate(&env);
        let treasury = Address::generate(&env);
        let maker = Address::generate(&env);
        let issuer = Address::generate(&env);
        let usdc = TokenClient::new(&env, &env.register_stellar_asset_contract_v2(issuer.clone()).address());
        let xlm = TokenClient::new(&env, &env.register_stellar_asset_contract_v2(issuer).address());
        let oracle = MockOracleClient::new(&env, &env.register(MockOracle, (admin.clone(), 14u32, 300u32)));
        let core = OptionsCoreClient::new(
            &env,
            &env.register(OptionsCore, (admin.clone(), usdc.address.clone(), treasury.clone())),
        );
        let sym = Symbol::new(&env, "XLM");
        core.set_underlying(&UnderlyingConfig {
            symbol: sym.clone(),
            token: xlm.address.clone(),
            oracle: oracle.address.clone(),
            oracle_asset: Asset::Other(sym.clone()),
            max_price_age: 900,
            enabled: true,
        });
        let rfq = RfqClient::new(&env, &env.register(Rfq, (admin.clone(), core.address.clone())));
        rfq.set_premium_token(&xlm.address, &true);
        let vault = OptionVaultClient::new(
            &env,
            &env.register(
                OptionVault,
                (
                    admin.clone(),
                    keeper.clone(),
                    core.address.clone(),
                    rfq.address.clone(),
                    String::from_str(&env, "XLM Covered Call"),
                    sym,
                    OptionKind::Call,
                    xlm.address.clone(),
                    params(),
                ),
            ),
        );
        StellarAssetClient::new(&env, &xlm.address).mint(&maker, &(1_000_000 * ONE));
        StellarAssetClient::new(&env, &usdc.address).mint(&maker, &(1_000_000 * ONE));
        let f = Fixture {
            env,
            admin,
            keeper,
            treasury,
            maker,
            core,
            rfq,
            oracle,
            usdc,
            xlm,
            vault,
            quote_id: core::cell::Cell::new(0),
        };
        f.set_price(ONE / 4);
        f
    }

    pub fn set_price(&self, price: i128) {
        let ts = self.env.ledger().timestamp();
        self.oracle.set_price(&Asset::Other(Symbol::new(&self.env, "XLM")), &(price * 10_000_000), &ts);
    }

    pub fn depositor(&self, amount: i128) -> Address {
        let a = Address::generate(&self.env);
        StellarAssetClient::new(&self.env, &self.xlm.address).mint(&a, &amount);
        a
    }

    pub fn series(&self, kind: OptionKind, strike: i128, expiry: u64) -> u32 {
        self.core.create_series(&self.admin, &Symbol::new(&self.env, "XLM"), &kind, &strike, &0, &expiry)
    }

    /// The maker's bid to buy `amount` options of `series_id` for `premium` of `token`.
    pub fn bid(&self, series_id: u32, amount: i128, premium: i128, token: &Address) -> Quote {
        self.quote_id.set(self.quote_id.get() + 1);
        Quote {
            id: self.quote_id.get(),
            maker: self.maker.clone(),
            taker: Some(self.vault.address.clone()),
            legs: vec![&self.env, Leg { series_id, amount, taker_buys: false, open: true }],
            premium_token: token.clone(),
            premium: -premium,
            valid_until: self.env.ledger().timestamp() + 60,
        }
    }

    /// Expires the round at `price` and settles it.
    pub fn finish_round(&self, price: i128) {
        self.env.ledger().set_timestamp(EXPIRY);
        self.set_price(price);
        self.vault.settle_round();
    }
}
