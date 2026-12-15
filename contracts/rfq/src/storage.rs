use kairos_shared::ttl::{INSTANCE_BUMP, INSTANCE_THRESHOLD, PERSISTENT_BUMP, PERSISTENT_THRESHOLD};
use soroban_sdk::{contracttype, Address, Env, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    // instance
    Admin,
    Core,
    PremiumTokens,
    Stats,
    // temporary (outlives the longest quote)
    Used(Address, u64),
    // persistent: a cancelled quote may name any future `valid_until`
    Cancelled(Address, u64),
}

#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct RfqStats {
    pub fills: u64,
    pub legs: u64,
    /// USDC premium only (other tokens are not summed).
    pub usdc_premium: i128,
}

/// Nonces live in temporary storage for this many ledgers (~2 days), well
/// beyond `MAX_QUOTE_LIFETIME`, so an expired nonce entry can never matter.
pub const NONCE_TTL_LEDGERS: u32 = 2 * 17_280;

pub fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
}

pub fn init(env: &Env, admin: &Address, core: &Address) {
    env.storage().instance().set(&DataKey::Admin, admin);
    env.storage().instance().set(&DataKey::Core, core);
}

pub fn admin(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Admin).unwrap()
}

pub fn core(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Core).unwrap()
}

pub fn premium_tokens(env: &Env) -> Vec<Address> {
    env.storage().instance().get(&DataKey::PremiumTokens).unwrap_or(Vec::new(env))
}

pub fn set_premium_tokens(env: &Env, v: &Vec<Address>) {
    env.storage().instance().set(&DataKey::PremiumTokens, v);
}

/// Filled (temporary entry: a filled quote expired within the hour) or
/// cancelled (persistent: a signed quote may still be live far ahead, so its
/// cancellation must not expire; archived entries are restored, never lost).
pub fn is_used(env: &Env, maker: &Address, id: u64) -> bool {
    env.storage().temporary().has(&DataKey::Used(maker.clone(), id))
        || env.storage().persistent().has(&DataKey::Cancelled(maker.clone(), id))
}

pub fn mark_cancelled(env: &Env, maker: &Address, id: u64) {
    let key = DataKey::Cancelled(maker.clone(), id);
    env.storage().persistent().set(&key, &true);
    env.storage().persistent().extend_ttl(&key, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
}

pub fn mark_used(env: &Env, maker: &Address, id: u64) {
    let key = DataKey::Used(maker.clone(), id);
    env.storage().temporary().set(&key, &true);
    env.storage().temporary().extend_ttl(&key, NONCE_TTL_LEDGERS, NONCE_TTL_LEDGERS);
}

pub fn stats(env: &Env) -> RfqStats {
    env.storage().instance().get(&DataKey::Stats).unwrap_or_default()
}

pub fn set_stats(env: &Env, s: &RfqStats) {
    env.storage().instance().set(&DataKey::Stats, s);
}
