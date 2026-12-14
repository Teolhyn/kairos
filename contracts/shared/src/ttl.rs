//! Storage TTL policy, identical across contracts (5s ledgers).

pub const DAY_IN_LEDGERS: u32 = 17_280;

pub const INSTANCE_BUMP: u32 = 30 * DAY_IN_LEDGERS;
pub const INSTANCE_THRESHOLD: u32 = INSTANCE_BUMP - DAY_IN_LEDGERS;

pub const PERSISTENT_BUMP: u32 = 60 * DAY_IN_LEDGERS;
pub const PERSISTENT_THRESHOLD: u32 = PERSISTENT_BUMP - 7 * DAY_IN_LEDGERS;
