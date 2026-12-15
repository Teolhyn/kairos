use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// Caller does not own the order / is not the admin.
    Unauthorized = 1,
    /// Size must be positive.
    InvalidSize = 2,
    /// Price must be positive and a multiple of the tick.
    InvalidPrice = 3,
    /// The series has expired.
    Expired = 4,
    /// The series has not expired (purge only works after expiry).
    NotExpired = 5,
    /// No order with that id.
    OrderNotFound = 6,
    /// A post-only order would have matched.
    WouldCross = 7,
    /// The book side holds the maximum number of resting orders.
    BookFull = 8,
    /// The owner has the maximum number of open orders.
    TooManyOrders = 9,
    /// The venue is paused in the core.
    Paused = 10,
    /// Arithmetic overflow.
    MathOverflow = 11,
    /// A resting order's premium value would be below the minimum.
    OrderTooSmall = 12,
}
