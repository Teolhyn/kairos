extern crate std;

use kairos_shared::{
    types::{Asset, Leg, OptionKind, Quote},
    SCALE,
};
use mock_oracle::{MockOracle, MockOracleClient};
use options_core::{OptionsCore, OptionsCoreClient, UnderlyingConfig};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, Env, Symbol,
};

use crate::{Rfq, RfqClient};

pub const ONE: i128 = SCALE;
pub const T0: u64 = 1_700_000_100;
pub const EXPIRY: u64 = T0 + 86_400 - (T0 + 86_400) % 300;

pub struct Fixture {
    pub env: Env,
    pub admin: Address,
    pub treasury: Address,
    pub core: OptionsCoreClient<'static>,
    pub rfq: RfqClient<'static>,
    pub usdc: TokenClient<'static>,
    pub xlm: TokenClient<'static>,
    pub call: u32,
    pub put: u32,
    pub maker: Address,
    pub taker: Address,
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
        let rfq = RfqClient::new(&env, &env.register(Rfq, (admin.clone(), core.address.clone())));
        let call = core.create_series(&admin, &sym, &OptionKind::Call, &(ONE / 4), &0, &EXPIRY);
        let put = core.create_series(&admin, &sym, &OptionKind::Put, &(ONE / 5), &0, &EXPIRY);
        let (maker, taker) = (Address::generate(&env), Address::generate(&env));
        for who in [&maker, &taker] {
            StellarAssetClient::new(&env, &usdc.address).mint(who, &(10_000 * ONE));
            StellarAssetClient::new(&env, &xlm.address).mint(who, &(10_000 * ONE));
        }
        Fixture { env, admin, treasury, core, rfq, usdc, xlm, call, put, maker, taker }
    }

    pub fn leg(&self, series_id: u32, amount: i128, taker_buys: bool) -> Leg {
        Leg { series_id, amount, taker_buys, open: true }
    }

    /// A one-leg quote where the taker buys `amount` of `series_id` for `premium` USDC.
    pub fn quote(&self, id: u64, series_id: u32, amount: i128, premium: i128) -> Quote {
        Quote {
            id,
            maker: self.maker.clone(),
            taker: None,
            legs: vec![&self.env, self.leg(series_id, amount, true)],
            premium_token: self.usdc.address.clone(),
            premium,
            valid_until: T0 + 60,
        }
    }
}
