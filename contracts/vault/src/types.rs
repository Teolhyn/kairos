use kairos_shared::types::OptionKind;
use soroban_sdk::{contracttype, Address, String, Symbol};

/// Risk guards and limits. Set by the admin, enforced on every roll.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultParams {
    /// Minimum distance from spot to strike, in bps (e.g. 500 = 5% OTM).
    pub min_otm_bps: u32,
    pub min_expiry_secs: u64,
    pub max_expiry_secs: u64,
    /// Minimum premium as bps of collateral (e.g. 5 = 0.05% per round).
    pub min_premium_bps: u32,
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
    pub rfq: Address,
}

/// The live round.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Round {
    pub index: u32,
    pub series_id: u32,
    pub strike: i128,
    pub expiry: u64,
    pub amount: i128,
    pub collateral: i128,
    /// Premium kept by the vault after RFQ and performance fees.
    pub premium: i128,
    pub started_at: u64,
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
    pub collateral: i128,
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
    pub keeper: Address,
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
