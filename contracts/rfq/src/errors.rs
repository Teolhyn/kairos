use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The quote is past `valid_until`.
    QuoteExpired = 1,
    /// `valid_until` is further ahead than allowed.
    QuoteTooLong = 2,
    /// This `(maker, id)` was already filled or cancelled.
    QuoteUsed = 3,
    /// The quote is reserved for another taker.
    WrongTaker = 4,
    /// Maker and taker are the same account.
    SelfTrade = 5,
    /// No legs or too many legs.
    InvalidLegs = 6,
    /// A leg amount is not positive.
    InvalidAmount = 7,
    /// The premium token is not on the allowlist.
    TokenNotAllowed = 8,
    /// The venue is paused in the core.
    Paused = 9,
    /// A leg's series has expired.
    Expired = 10,
    /// Arithmetic overflow.
    MathOverflow = 11,
}
