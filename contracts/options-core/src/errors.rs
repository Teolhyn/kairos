use soroban_sdk::contracterror;

/// Errors of the options core. Codes are stable: the TypeScript SDK maps them.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// Caller lacks the required role.
    Unauthorized = 1,
    /// Writing and transfers are paused by the guardian.
    Paused = 2,
    /// The underlying is not configured.
    UnderlyingNotFound = 3,
    /// The underlying is configured but disabled for new series.
    UnderlyingDisabled = 4,
    /// Strikes are not positive or not ordered `K1 < K2` for spreads.
    InvalidStrikes = 5,
    /// Expiry is in the past or too far ahead.
    InvalidExpiry = 6,
    /// An identical series is already listed.
    SeriesExists = 7,
    /// No series with that id.
    SeriesNotFound = 8,
    /// Amount must be positive.
    InvalidAmount = 9,
    /// The series has expired.
    Expired = 10,
    /// The series has not expired yet.
    NotExpired = 11,
    /// The settlement price is already fixed.
    AlreadySettled = 12,
    /// The settlement price is not fixed yet.
    NotSettled = 13,
    /// The oracle has no price for the requested time.
    PriceUnavailable = 14,
    /// The oracle's latest price is older than allowed.
    StalePrice = 15,
    /// Not enough longs.
    InsufficientLong = 16,
    /// Not enough shorts.
    InsufficientShort = 17,
    /// A fee exceeds its hard cap.
    FeeTooHigh = 18,
    /// Manual settlement is only allowed after the grace period.
    GraceNotElapsed = 19,
    /// Arithmetic overflow.
    MathOverflow = 20,
    /// No admin transfer is pending.
    NoPendingAdmin = 21,
    /// Price must be positive.
    InvalidPrice = 22,
    /// Sender and recipient are the same.
    SelfTransfer = 23,
    /// The oracle has a price for the expiry: settle through `settle_series`.
    OraclePriceAvailable = 24,
    /// The underlying config is unusable (token decimals, price age or oracle).
    InvalidUnderlying = 25,
    /// `migrate_holdings` has already run.
    AlreadyMigrated = 26,
}
