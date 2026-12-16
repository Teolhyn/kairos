//! Storage TTL policy, identical across contracts (5s ledgers).

pub const DAY_IN_LEDGERS: u32 = 17_280;

pub const INSTANCE_BUMP: u32 = 30 * DAY_IN_LEDGERS;
pub const INSTANCE_THRESHOLD: u32 = INSTANCE_BUMP - DAY_IN_LEDGERS;

/// Rent paid for persistent entries when written or read in a transaction.
/// Options live 1-7 days, so 10 days covers expiry plus settlement; an entry
/// that goes untouched longer is archived, never lost, and restored on use.
pub const PERSISTENT_BUMP: u32 = 10 * DAY_IN_LEDGERS;
/// Top up once fewer than 7 days remain.
pub const PERSISTENT_THRESHOLD: u32 = PERSISTENT_BUMP - 3 * DAY_IN_LEDGERS;
