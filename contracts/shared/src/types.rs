//! Data types that cross contract boundaries.
//!
//! Units, everywhere:
//! - option amounts: 7 decimals, `1_0000000` covers one unit of the underlying;
//! - strikes and prices: USDC per unit of underlying, 7 decimals;
//! - fees: basis points (`1 bps = 0.01%`).
use soroban_sdk::{contracttype, Address, Symbol, Vec};

/// Payoff shape of a series. All are European and cash-settled.
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum OptionKind {
    /// Pays `max(S-K, 0)/S` units of the underlying; collateral is the underlying.
    Call = 0,
    /// Pays `max(K-S, 0)` USDC; collateral is `K` USDC.
    Put = 1,
    /// Pays `clamp(S-K1, 0, K2-K1)` USDC; collateral is `K2-K1` USDC.
    CallSpread = 2,
    /// Pays `clamp(K2-S, 0, K2-K1)` USDC; collateral is `K2-K1` USDC.
    PutSpread = 3,
}

impl OptionKind {
    /// Spreads are two-strike, defined-risk instruments.
    pub fn is_spread(&self) -> bool {
        matches!(self, OptionKind::CallSpread | OptionKind::PutSpread)
    }

    /// Whether the series gains when the underlying rises.
    pub fn is_bullish(&self) -> bool {
        matches!(self, OptionKind::Call | OptionKind::CallSpread)
    }
}

/// An option series listed in the core.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Series {
    pub id: u32,
    /// Underlying ticker, e.g. `XLM`, `BTC`, `ETH`.
    pub underlying: Symbol,
    pub kind: OptionKind,
    /// Strike (K, or K1 for spreads).
    pub strike: i128,
    /// Upper strike K2 for spreads, `0` for vanilla options.
    pub strike2: i128,
    /// Unix seconds.
    pub expiry: u64,
    /// Token writers lock and holders are paid in.
    pub collateral_token: Address,
}

/// Fixed settlement of an expired series.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Settlement {
    /// Underlying price at expiry, USDC with 7 decimals.
    pub price: i128,
    pub settled_at: u64,
    /// `true` when set by the admin fallback instead of the oracle.
    pub manual: bool,
}

/// Protocol fee schedule, owned by the core and read by every venue contract.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FeeConfig {
    pub treasury: Address,
    /// Charged to the taker on traded premium (book and RFQ).
    pub taker_bps: u32,
    /// Charged to long holders on the in-the-money payout at redemption.
    pub settlement_bps: u32,
    /// Charged by vaults on the premium they earn.
    pub vault_performance_bps: u32,
}

/// A trade direction.
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Side {
    Buy = 0,
    Sell = 1,
}

impl Side {
    pub fn opposite(&self) -> Side {
        match self {
            Side::Buy => Side::Sell,
            Side::Sell => Side::Buy,
        }
    }
}

/// One leg of an RFQ quote.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Leg {
    pub series_id: u32,
    /// Option amount, 7 decimals.
    pub amount: i128,
    /// `true` when the taker receives the longs (the maker sells).
    pub taker_buys: bool,
    /// `true`: the seller writes new options (locks collateral).
    /// `false`: the seller transfers longs it already holds.
    pub open: bool,
}

/// A firm quote signed by a market maker through Soroban authorization.
///
/// The maker authorizes `rfq.execute` with exactly this value as its argument
/// (`require_auth_for_args`), so the quote cannot be altered by the taker.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Quote {
    /// Maker-chosen nonce; each `(maker, id)` fills at most once.
    pub id: u64,
    pub maker: Address,
    /// Restricts the fill to one taker when set.
    pub taker: Option<Address>,
    pub legs: Vec<Leg>,
    pub premium_token: Address,
    /// Net premium: positive means the taker pays the maker, negative the reverse.
    pub premium: i128,
    /// Unix seconds after which the quote is void.
    pub valid_until: u64,
}

/// SEP-40 asset identifier (Reflector-compatible encoding).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// How the core collateralizes and prices an underlying (mirrors the core's
/// `UnderlyingConfig`, so other contracts can read it).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UnderlyingInfo {
    pub symbol: Symbol,
    pub token: Address,
    pub oracle: Address,
    pub oracle_asset: Asset,
    pub max_price_age: u64,
    pub enabled: bool,
}

/// SEP-40 price record.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}
