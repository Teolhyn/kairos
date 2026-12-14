use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// Price must be positive.
    InvalidPrice = 1,
    /// Timestamp is in the future or older than the last record.
    InvalidTimestamp = 2,
}
