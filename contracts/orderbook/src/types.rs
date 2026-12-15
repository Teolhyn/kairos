use kairos_shared::types::Side;
use soroban_sdk::{contracttype, Address};

/// How long an order may live.
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum TimeInForce {
    /// Good till cancelled: unfilled size rests on the book.
    Gtc = 0,
    /// Immediate or cancel: unfilled size is dropped.
    Ioc = 1,
    /// Rests only; rejected if it would take liquidity.
    PostOnly = 2,
}

/// A resting order.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Order {
    pub id: u64,
    pub owner: Address,
    pub series_id: u32,
    pub side: Side,
    /// USDC per option, 7 decimals.
    pub price: i128,
    /// Remaining size, 7 decimals.
    pub size: i128,
    /// USDC still escrowed (buy orders; `0` for sells, whose escrow is `size` longs).
    pub escrow: i128,
    pub created_at: u64,
}

/// Compact book entry: price and remaining size are stored inline so
/// matching, insertion and depth views never load orders they do not touch.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BookEntry {
    pub price: i128,
    pub id: u64,
    /// Mirrors the order's remaining size.
    pub size: i128,
}

/// Outcome of `place_order`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlaceResult {
    /// Id of the resting remainder, `0` if nothing rests.
    pub order_id: u64,
    pub filled: i128,
    /// Premium exchanged on the filled size, before fees.
    pub premium: i128,
    /// Taker fee paid.
    pub fee: i128,
    pub rested: i128,
}

/// Aggregated price level.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Level {
    pub price: i128,
    pub size: i128,
    pub orders: u32,
}

/// Top of book; zero price/size means the side is empty.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Top {
    pub bid: i128,
    pub bid_size: i128,
    pub ask: i128,
    pub ask_size: i128,
}

#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct SeriesStats {
    pub last_price: i128,
    pub volume: i128,
    pub premium: i128,
    pub trades: u32,
}

#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct VenueStats {
    pub premium: i128,
    pub fees: i128,
    pub trades: u64,
}
