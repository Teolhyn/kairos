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
    pub size: i128,
    pub start_rate: i128,
    pub floor_rate: i128,
    /// Option value per option (vault asset) and the volatility it used.
    pub value: i128,
    pub vol_bps: u32,
    pub spot: i128,
    pub opened_by: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Sold {
    #[topic]
    pub index: u32,
    #[topic]
    pub buyer: Address,
    pub series_id: u32,
    pub amount: i128,
    /// Price per option the buyer paid, in the vault asset (at least the auction's).
    pub price: i128,
    /// What the buyer paid the vault (`price * amount`).
    pub cost: i128,
    /// Taker fee the buyer paid on top, to the treasury.
    pub fee: i128,
    /// Performance fee the vault paid out of `cost`.
    pub performance_fee: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Repriced {
    #[topic]
    pub index: u32,
    pub spot: i128,
    pub start_rate: i128,
    pub floor_rate: i128,
    pub value: i128,
    pub vol_bps: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RoundSettled {
    #[topic]
    pub index: u32,
    pub series_id: u32,
    pub sold: i128,
    pub settlement_price: i128,
    pub loss: i128,
    pub pps: i128,
}
