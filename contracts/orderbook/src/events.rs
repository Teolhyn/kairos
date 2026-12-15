use kairos_shared::types::Side;
use soroban_sdk::{contractevent, Address};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrderPlaced {
    #[topic]
    pub series_id: u32,
    #[topic]
    pub owner: Address,
    pub order_id: u64,
    pub side: Side,
    pub price: i128,
    pub size: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrderCancelled {
    #[topic]
    pub series_id: u32,
    #[topic]
    pub owner: Address,
    pub order_id: u64,
    pub size: i128,
}

/// One fill. `taker_side` is the aggressor's side.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Trade {
    #[topic]
    pub series_id: u32,
    #[topic]
    pub maker: Address,
    #[topic]
    pub taker: Address,
    pub maker_order_id: u64,
    pub taker_side: Side,
    pub price: i128,
    pub size: i128,
    pub premium: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MinNotionalSet {
    pub min_notional: i128,
}
