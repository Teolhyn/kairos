extern crate std;

use kairos_shared::{
    types::{Asset, OptionKind, Side},
    SCALE,
};
use mock_oracle::{MockOracle, MockOracleClient};
use options_core::{OptionsCore, OptionsCoreClient, UnderlyingConfig};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, Env, Symbol,
};

use crate::{OrderBook, OrderBookClient, PlaceResult, TimeInForce};

pub const ONE: i128 = SCALE;
pub const T0: u64 = 1_700_000_100;
pub const EXPIRY: u64 = T0 + 86_400 - (T0 + 86_400) % 300;
/// 0.01 USDC
pub const CENT: i128 = SCALE / 100;

pub struct Fixture {
    pub env: Env,
    pub admin: Address,
    pub treasury: Address,
    pub core: OptionsCoreClient<'static>,
    pub book: OrderBookClient<'static>,
    pub usdc: TokenClient<'static>,
    /// An XLM put, strike 0.20 (0.2 USDC collateral per option).
    pub put: u32,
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
        let xlm = env.register_stellar_asset_contract_v2(issuer).address();
        let oracle = MockOracleClient::new(&env, &env.register(MockOracle, (admin.clone(), 14u32, 300u32)));
        let core = OptionsCoreClient::new(
            &env,
            &env.register(OptionsCore, (admin.clone(), usdc.address.clone(), treasury.clone())),
        );
        let sym = Symbol::new(&env, "XLM");
        core.set_underlying(&UnderlyingConfig {
            symbol: sym.clone(),
            token: xlm,
            oracle: oracle.address.clone(),
            oracle_asset: Asset::Other(sym.clone()),
            max_price_age: 900,
            enabled: true,
        });
        let book = OrderBookClient::new(&env, &env.register(OrderBook, (admin.clone(), core.address.clone())));
        let put = core.create_series(&admin, &sym, &OptionKind::Put, &(ONE / 5), &0, &EXPIRY);
        // Most tests trade tiny sizes; the dust floor has its own tests.
        book.set_min_notional(&0);
        Fixture { env, admin, treasury, core, book, usdc, put }
    }

    /// A funded account (1M USDC).
    pub fn trader(&self) -> Address {
        let a = Address::generate(&self.env);
        StellarAssetClient::new(&self.env, &self.usdc.address).mint(&a, &(1_000_000 * ONE));
        a
    }

    pub fn ask(&self, who: &Address, price: i128, size: i128) -> PlaceResult {
        self.book.sell_to_open(who, &self.put, &price, &size, &TimeInForce::Gtc)
    }

    pub fn bid(&self, who: &Address, price: i128, size: i128) -> PlaceResult {
        self.book.place_order(who, &self.put, &Side::Buy, &price, &size, &TimeInForce::Gtc)
    }

    pub fn long(&self, who: &Address) -> i128 {
        self.core.long_balance(&self.put, who)
    }

    pub fn spent(&self, who: &Address) -> i128 {
        1_000_000 * ONE - self.usdc.balance(who)
    }
}
