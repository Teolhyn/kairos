use kairos_shared::types::OptionKind;
use soroban_sdk::{contracttype, Address, String, Symbol};

/// Auction settings and risk guards. Set by the admin, enforced on-chain.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultParams {
    /// Strike band against the oracle spot, in bps: at least `min_otm_bps`
    /// out of the money (also checked at every fill) and at most `max_otm_bps`
    /// (checked at the start, so a starter cannot pick an absurd strike).
    pub min_otm_bps: u32,
    pub max_otm_bps: u32,
    /// Time to expiry allowed at the start. `min_expiry_secs` is also the sale
    /// cutoff: nothing sells once less than that remains.
    pub min_expiry_secs: u64,
    pub max_expiry_secs: u64,
    /// Auction start and floor price as multiples (bps) of the option's
    /// on-chain value: e.g. 13000 and 6000 run from 1.3x to 0.6x of it.
    pub start_mult_bps: u32,
    pub floor_mult_bps: u32,
    /// Realized volatility from the oracle's recent history is scaled by
    /// this (bps; implied volatility usually trades above realized) and then
    /// clamped to `min_vol_bps..=max_vol_bps` (annualized bps).
    pub vol_mult_bps: u32,
    pub min_vol_bps: u32,
    pub max_vol_bps: u32,
    /// Oracle records read for the volatility estimate, and the fewest
    /// returns accepted (fewer and the round cannot be priced).
    pub vol_records: u32,
    pub min_vol_samples: u32,
    /// Seconds the price takes to fall from the start to the floor.
    pub auction_secs: u64,
    /// Fills revert once spot has moved more than this (bps) since the
    /// auction priced; anyone may then `reprice`.
    pub max_spot_move_bps: u32,
    /// Smallest fill, in bps of the round's size, unless it takes the rest.
    pub min_fill_bps: u32,
    /// Maximum shareholder assets plus pending deposits.
    pub deposit_cap: i128,
}

/// Static description of a vault.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultConfig {
    pub name: String,
    pub underlying: Symbol,
    /// `Call` (covered call) or `Put` (cash-secured put).
    pub kind: OptionKind,
    /// Collateral and accounting asset.
    pub asset: Address,
    pub core: Address,
}

/// The live round and its auction.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Round {
    pub index: u32,
    pub series_id: u32,
    pub strike: i128,
    pub expiry: u64,
    /// Options on offer this round.
    pub size: i128,
    /// Options sold so far.
    pub sold: i128,
    /// Collateral locked in the core for the options sold.
    pub collateral: i128,
    /// Premium buyers paid (before the performance fee).
    pub proceeds: i128,
    /// Premium kept by the vault after the performance fee.
    pub premium: i128,
    /// Auction start and floor rates: 7-decimal fractions of collateral per option.
    pub start_rate: i128,
    pub floor_rate: i128,
    /// The option's on-chain value per option, in the vault asset, when the
    /// current price path was set.
    pub value: i128,
    /// Annualized volatility (bps) the value used, before the smile.
    pub vol_bps: u32,
    /// When the current price path began (the start, or the last re-price).
    pub auction_start: u64,
    /// Oracle spot the current price path was set at.
    pub spot_ref: i128,
    pub started_at: u64,
    /// Shareholder assets when the round started (for the opening share price).
    pub assets_at_start: i128,
}

/// Why the auction is or is not selling right now.
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Guard {
    /// Buys go through.
    Open = 0,
    /// Spot moved too far since the price was set: anyone may `reprice`.
    SpotMoved = 1,
    /// The strike is no longer far enough out of the money.
    NotOtm = 2,
    /// Past the sale cutoff.
    Closed = 3,
    /// Everything is sold.
    SoldOut = 4,
    /// The oracle price is stale.
    Stale = 5,
}

/// The live auction, priced at the current ledger time.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Auction {
    /// Price per option, in the vault asset.
    pub price: i128,
    /// Options still for sale.
    pub remaining: i128,
    /// Smallest buy accepted (unless it takes `remaining`).
    pub min_fill: i128,
    pub guard: Guard,
    /// Oracle spot now (0 when stale).
    pub spot: i128,
}

/// Outcome of a finished round, kept for the APR history.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EpochResult {
    pub index: u32,
    pub series_id: u32,
    pub strike: i128,
    pub settlement_price: i128,
    pub started_at: u64,
    pub expiry: u64,
    /// Options offered and sold.
    pub size: i128,
    pub sold: i128,
    pub collateral: i128,
    /// Premium buyers paid, and what the vault kept after the performance fee.
    pub proceeds: i128,
    pub premium: i128,
    /// Collateral paid to option holders.
    pub loss: i128,
    /// Assets per share (7 decimals) when the round opened / closed.
    pub pps_start: i128,
    pub pps_end: i128,
}

/// Assets and shares at an epoch boundary; queued deposits and
/// withdrawals of that epoch convert at this ratio.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Snapshot {
    pub assets: i128,
    pub shares: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingDeposit {
    pub epoch: u32,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WithdrawRequest {
    pub epoch: u32,
    pub shares: i128,
}

/// Aggregate vault state for UIs.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultInfo {
    pub config: VaultConfig,
    pub params: VaultParams,
    pub epoch: u32,
    pub total_assets: i128,
    pub total_shares: i128,
    pub pending_deposits: i128,
    pub queued_shares: i128,
    pub reserved: i128,
    /// Assets per share, 7 decimals.
    pub pps: i128,
    /// Whether a round is live (see `round()`).
    pub round_active: bool,
    pub rounds_completed: u32,
}

/// One account's view of the vault.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UserPosition {
    /// Active shares, including deposits already converted at a boundary.
    pub shares: i128,
    /// Value of `shares` at the current share price.
    pub assets: i128,
    /// Deposit waiting for the current round to end.
    pub pending_deposit: i128,
    /// Shares queued to withdraw when the current round ends.
    pub queued_shares: i128,
    /// Assets ready to `claim`.
    pub claimable: i128,
}
