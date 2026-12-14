//! Core events. Accounts and series ids are topics so indexers can filter by either.
use kairos_shared::types::{FeeConfig, OptionKind};
use soroban_sdk::{contractevent, Address, Symbol};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminProposed {
    pub current: Address,
    pub proposed: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminChanged {
    pub admin: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PauseChanged {
    pub by: Address,
    pub paused: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FeesUpdated {
    pub fees: FeeConfig,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UnderlyingSet {
    #[topic]
    pub symbol: Symbol,
    pub token: Address,
    pub oracle: Address,
    pub enabled: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SeriesCreated {
    #[topic]
    pub series_id: u32,
    #[topic]
    pub underlying: Symbol,
    pub kind: OptionKind,
    pub strike: i128,
    pub strike2: i128,
    pub expiry: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Written {
    #[topic]
    pub series_id: u32,
    #[topic]
    pub writer: Address,
    pub long_to: Address,
    pub amount: i128,
    pub collateral: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Transferred {
    #[topic]
    pub series_id: u32,
    #[topic]
    pub from: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Closed {
    #[topic]
    pub series_id: u32,
    #[topic]
    pub owner: Address,
    pub amount: i128,
    pub collateral_released: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SeriesSettled {
    #[topic]
    pub series_id: u32,
    pub price: i128,
    pub manual: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Redeemed {
    #[topic]
    pub series_id: u32,
    #[topic]
    pub holder: Address,
    pub amount: i128,
    pub payout: i128,
    pub fee: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ShortSettled {
    #[topic]
    pub series_id: u32,
    #[topic]
    pub writer: Address,
    pub amount: i128,
    pub collateral_returned: i128,
}
