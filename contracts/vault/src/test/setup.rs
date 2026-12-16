extern crate std;

use kairos_shared::{
    types::{Asset, OptionKind},
    SCALE,
};
use mock_oracle::{MockOracle, MockOracleClient};
use options_core::{OptionsCore, OptionsCoreClient, UnderlyingConfig};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, Env, String, Symbol,
};

use crate::{OptionVault, OptionVaultClient, Round, VaultParams};

pub const ONE: i128 = SCALE;
pub const T0: u64 = 1_700_000_100;
pub const DAY: u64 = 86_400;
pub const EXPIRY: u64 = T0 + 7 * DAY - (T0 + 7 * DAY) % 300;
pub const AUCTION: u64 = 3_600;
/// A call 20% out of the money at the starting spot of 0.25.
pub const STRIKE: i128 = 3 * ONE / 10;
/// The oracle's history swings this much (bps) every 5-minute record:
/// realized volatility of about 81%.
pub const SWING_BPS: i128 = 25;
/// Realized volatility of that history, in bps: ln(1.0025) * sqrt(year / 300s).
pub const HIST_VOL_BPS: u32 = 8_095;

pub struct Fixture {
    pub env: Env,
    pub admin: Address,
    pub treasury: Address,
    pub core: OptionsCoreClient<'static>,
    pub oracle: MockOracleClient<'static>,
    pub usdc: TokenClient<'static>,
    pub xlm: TokenClient<'static>,
    /// XLM covered-call vault.
    pub vault: OptionVaultClient<'static>,
}

pub fn params() -> VaultParams {
    VaultParams {
        min_otm_bps: 500,
        max_otm_bps: 3_000,
        min_expiry_secs: DAY,
        max_expiry_secs: 8 * DAY,
        start_mult_bps: 13_000,
        floor_mult_bps: 6_000,
        vol_mult_bps: 10_000,
        min_vol_bps: 1_000,
        max_vol_bps: 30_000,
        vol_records: 20,
        min_vol_samples: 10,
        auction_secs: AUCTION,
        max_spot_move_bps: 200,
        min_fill_bps: 100,
        deposit_cap: 1_000_000 * ONE,
    }
}

impl Fixture {
    pub fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(T0);
        let admin = Address::generate(&env);
        let treasury = Address::generate(&env);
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
        let vault = Self::register(&env, &admin, &core, "XLM Covered Call", OptionKind::Call, &xlm.address);
        let f = Fixture { env, admin, treasury, core, oracle, usdc, xlm, vault };
        f.set_price(ONE / 4);
        f
    }

    pub fn register(
        env: &Env,
        admin: &Address,
        core: &OptionsCoreClient,
        name: &str,
        kind: OptionKind,
        asset: &Address,
    ) -> OptionVaultClient<'static> {
        OptionVaultClient::new(
            env,
            &env.register(
                OptionVault,
                (
                    admin.clone(),
                    core.address.clone(),
                    String::from_str(env, name),
                    Symbol::new(env, "XLM"),
                    kind,
                    asset.clone(),
                    params(),
                ),
            ),
        )
    }

    /// Records `price` now, after `records` earlier 5-minute records that
    /// alternate between `price` and `price` + [`SWING_BPS`].
    pub fn set_price_with_history(&self, price: i128, records: u64) {
        let ts = self.env.ledger().timestamp();
        let asset = Asset::Other(Symbol::new(&self.env, "XLM"));
        let raw = price * 10_000_000;
        let now = ts - ts % 300;
        for i in (1..=records).rev() {
            if now < i * 300 {
                continue;
            }
            let p = if i % 2 == 1 { raw * (10_000 + SWING_BPS) / 10_000 } else { raw };
            self.oracle.set_price(&asset, &p, &(now - i * 300));
        }
        self.oracle.set_price(&asset, &raw, &ts);
    }

    /// Records `price` now, with 20 records of history behind it.
    pub fn set_price(&self, price: i128) {
        self.set_price_with_history(price, 20);
    }

    /// Moves the clock to `ts` and records `price` there.
    pub fn warp(&self, ts: u64, price: i128) {
        self.env.ledger().set_timestamp(ts);
        self.set_price(price);
    }

    /// A fresh account holding `amount` of `token`.
    pub fn funded(&self, token: &TokenClient, amount: i128) -> Address {
        let a = Address::generate(&self.env);
        StellarAssetClient::new(&self.env, &token.address).mint(&a, &amount);
        a
    }

    pub fn depositor(&self, amount: i128) -> Address {
        self.funded(&self.xlm, amount)
    }

    pub fn series(&self, kind: OptionKind, strike: i128, expiry: u64) -> u32 {
        self.core.create_series(&self.admin, &Symbol::new(&self.env, "XLM"), &kind, &strike, &0, &expiry)
    }

    /// Opens a round on the standard 20% OTM call.
    pub fn start(&self) -> Round {
        let call = self.series(OptionKind::Call, STRIKE, EXPIRY);
        self.vault.start_round(&Address::generate(&self.env), &call)
    }

    /// Expires the round at `price` and settles it.
    pub fn finish_round(&self, price: i128) {
        self.warp(EXPIRY, price);
        self.vault.settle_round();
    }
}
