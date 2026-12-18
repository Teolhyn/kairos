use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// Caller is not the admin.
    Unauthorized = 1,
    /// Amount must be positive.
    InvalidAmount = 2,
    /// A round is live; the action needs an idle vault.
    RoundActive = 3,
    /// No round is live.
    NoRound = 4,
    /// The live round has not expired yet.
    RoundNotExpired = 5,
    /// Series underlying, kind or collateral do not match the vault.
    WrongSeries = 6,
    /// Expiry is outside the allowed window.
    ExpiryOutOfRange = 7,
    /// Strike is not far enough out of the money.
    NotOutOfTheMoney = 8,
    /// The offered price per option is below the auction's price now.
    PriceBelowAuction = 9,
    /// Spot moved too far since the auction priced: `reprice` first.
    SpotMoved = 10,
    /// Deposit would exceed the cap.
    CapExceeded = 11,
    /// Not enough shares.
    InsufficientShares = 12,
    /// No processed withdrawal to claim.
    NothingToClaim = 13,
    /// Vault has nothing to deploy.
    NothingToDeploy = 14,
    /// Arithmetic overflow.
    MathOverflow = 15,
    /// Vault kind must be Call or Put; parameters must be consistent.
    InvalidParams = 16,
    /// No pending deposit to cancel.
    NoPendingDeposit = 17,
    /// Past the sale cutoff.
    SaleClosed = 18,
    /// Buy is below the minimum fill and does not take the rest.
    FillTooSmall = 19,
    /// Buy is larger than what is left, or nothing is left.
    NothingToSell = 20,
    /// Re-pricing needs spot to have moved past the guard with the strike still out of the money.
    RepriceNotAllowed = 21,
    /// The oracle's recent history is too thin to measure volatility.
    VolUnavailable = 22,
    /// The option is worth too little to sell: pick a strike nearer the money or a later expiry.
    ValueTooLow = 23,
}
