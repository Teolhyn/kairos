use soroban_sdk::{contractevent, Address};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Deposited {
    #[topic]
    pub user: Address,
    pub amount: i128,
    /// Shares minted now (0 when queued for the round's end).
    pub shares: i128,
    pub queued: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DepositCancelled {
    #[topic]
    pub user: Address,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdrawn {
    #[topic]
    pub user: Address,
    pub shares: i128,
    /// Assets paid now (0 when queued).
    pub assets: i128,
    pub queued: bool,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Claimed {
    #[topic]
    pub user: Address,
    pub assets: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RoundOpened {
    #[topic]
    pub index: u32,
    pub series_id: u32,
    pub amount: i128,
    pub collateral: i128,
    pub premium: i128,
    pub performance_fee: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RoundSettled {
    #[topic]
    pub index: u32,
    pub series_id: u32,
    pub settlement_price: i128,
    pub loss: i128,
    pub pps: i128,
}
