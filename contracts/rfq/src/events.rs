use soroban_sdk::{contractevent, Address};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QuoteFilled {
    #[topic]
    pub maker: Address,
    #[topic]
    pub taker: Address,
    pub quote_id: u64,
    pub legs: u32,
    pub premium_token: Address,
    pub premium: i128,
    pub fee: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QuoteCancelled {
    #[topic]
    pub maker: Address,
    pub quote_id: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PremiumTokenSet {
    pub token: Address,
    pub allowed: bool,
}
