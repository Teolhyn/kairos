use kairos_shared::types::{Asset, OptionKind};
use soroban_sdk::{contracttype, Address, Symbol};

/// How an underlying is collateralized and priced.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UnderlyingConfig {
    pub symbol: Symbol,
    /// Token locked by call writers (e.g. the XLM SAC, wBTC).
    pub token: Address,
    /// SEP-40 oracle (Reflector) quoting the underlying in USD.
    pub oracle: Address,
    /// The asset id at that oracle, e.g. `Other(BTC)`.
    pub oracle_asset: Asset,
    /// Maximum age, in seconds, of a spot price used for risk checks.
    pub max_price_age: u64,
    /// New series may be listed only while enabled.
    pub enabled: bool,
}

/// The price source a series settles against, fixed when it is listed so a
/// later `set_underlying` cannot change how a live series settles.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceSource {
    pub oracle: Address,
    pub oracle_asset: Asset,
}

/// Natural key used to reject duplicate listings.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SeriesKey {
    pub underlying: Symbol,
    pub kind: OptionKind,
    pub strike: i128,
    pub strike2: i128,
    pub expiry: u64,
}

/// Aggregates of one series.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct SeriesTotals {
    /// Outstanding longs. Equal to `short` until settlement starts.
    pub long: i128,
    /// Outstanding shorts.
    pub short: i128,
    /// Collateral held for the series, in the collateral token.
    pub collateral: i128,
}

/// One account's balances in one series, stored as a single entry so a trade
/// creates (and pays rent for) one entry per account instead of three.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Holding {
    pub long: i128,
    pub short: i128,
    /// Collateral this account locked as a writer.
    pub collateral: i128,
}

/// One account's exposure to one series.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Position {
    pub series_id: u32,
    pub long: i128,
    pub short: i128,
    pub collateral: i128,
}

/// One listing request for `create_series_batch`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SeriesSpec {
    pub underlying: Symbol,
    pub kind: OptionKind,
    pub strike: i128,
    pub strike2: i128,
    pub expiry: u64,
}
