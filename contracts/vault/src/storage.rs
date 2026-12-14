//! Typed access to vault state.
use kairos_shared::ttl::{INSTANCE_BUMP, INSTANCE_THRESHOLD, PERSISTENT_BUMP, PERSISTENT_THRESHOLD};
use soroban_sdk::{contracttype, Address, Env, IntoVal, TryFromVal, Val, Vec};

use crate::types::{EpochResult, PendingDeposit, Round, Snapshot, VaultConfig, VaultParams, WithdrawRequest};

/// Rounds of history kept on-chain.
pub const MAX_HISTORY: u32 = 52;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    // instance
    Admin,
    Keeper,
    Config,
    Params,
    State,
    Round,
    // persistent
    Shares(Address),
    Deposit(Address),
    Withdrawal(Address),
    Snapshot(u32),
    History,
}

/// Pool accounting. `total_assets` excludes pending deposits and reserved
/// withdrawals: it is exactly what the shares own (idle plus locked).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct State {
    pub epoch: u32,
    pub total_assets: i128,
    pub total_shares: i128,
    pub pending_total: i128,
    pub queued_shares: i128,
    pub reserved: i128,
    pub rounds_completed: u32,
}

pub fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
}

fn get_p<V: TryFromVal<Env, Val>>(env: &Env, key: &DataKey) -> Option<V> {
    let v = env.storage().persistent().get(key);
    if v.is_some() {
        env.storage().persistent().extend_ttl(key, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
    }
    v
}

fn set_p<V: IntoVal<Env, Val>>(env: &Env, key: &DataKey, v: &V) {
    env.storage().persistent().set(key, v);
    env.storage().persistent().extend_ttl(key, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
}

pub fn admin(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Admin).unwrap()
}

pub fn set_admin(env: &Env, a: &Address) {
    env.storage().instance().set(&DataKey::Admin, a);
}

pub fn keeper(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Keeper).unwrap()
}

pub fn set_keeper(env: &Env, a: &Address) {
    env.storage().instance().set(&DataKey::Keeper, a);
}

pub fn config(env: &Env) -> VaultConfig {
    env.storage().instance().get(&DataKey::Config).unwrap()
}

pub fn set_config(env: &Env, c: &VaultConfig) {
    env.storage().instance().set(&DataKey::Config, c);
}

pub fn params(env: &Env) -> VaultParams {
    env.storage().instance().get(&DataKey::Params).unwrap()
}

pub fn set_params(env: &Env, p: &VaultParams) {
    env.storage().instance().set(&DataKey::Params, p);
}

pub fn state(env: &Env) -> State {
    env.storage().instance().get(&DataKey::State).unwrap_or(State {
        epoch: 1,
        total_assets: 0,
        total_shares: 0,
        pending_total: 0,
        queued_shares: 0,
        reserved: 0,
        rounds_completed: 0,
    })
}

pub fn set_state(env: &Env, s: &State) {
    env.storage().instance().set(&DataKey::State, s);
}

pub fn round(env: &Env) -> Option<Round> {
    env.storage().instance().get(&DataKey::Round)
}

pub fn set_round(env: &Env, r: Option<&Round>) {
    match r {
        Some(r) => env.storage().instance().set(&DataKey::Round, r),
        None => env.storage().instance().remove(&DataKey::Round),
    }
}

pub fn shares(env: &Env, who: &Address) -> i128 {
    get_p(env, &DataKey::Shares(who.clone())).unwrap_or(0)
}

pub fn set_shares(env: &Env, who: &Address, v: i128) {
    let key = DataKey::Shares(who.clone());
    if v == 0 {
        env.storage().persistent().remove(&key);
    } else {
        set_p(env, &key, &v);
    }
}

pub fn deposit(env: &Env, who: &Address) -> Option<PendingDeposit> {
    get_p(env, &DataKey::Deposit(who.clone()))
}

pub fn set_deposit(env: &Env, who: &Address, d: Option<&PendingDeposit>) {
    let key = DataKey::Deposit(who.clone());
    match d {
        Some(d) => set_p(env, &key, d),
        None => env.storage().persistent().remove(&key),
    }
}

pub fn withdrawal(env: &Env, who: &Address) -> Option<WithdrawRequest> {
    get_p(env, &DataKey::Withdrawal(who.clone()))
}

pub fn set_withdrawal(env: &Env, who: &Address, w: Option<&WithdrawRequest>) {
    let key = DataKey::Withdrawal(who.clone());
    match w {
        Some(w) => set_p(env, &key, w),
        None => env.storage().persistent().remove(&key),
    }
}

pub fn snapshot(env: &Env, epoch: u32) -> Snapshot {
    get_p(env, &DataKey::Snapshot(epoch)).unwrap_or_default()
}

pub fn set_snapshot(env: &Env, epoch: u32, s: &Snapshot) {
    set_p(env, &DataKey::Snapshot(epoch), s);
}

pub fn history(env: &Env) -> Vec<EpochResult> {
    get_p(env, &DataKey::History).unwrap_or(Vec::new(env))
}

pub fn push_history(env: &Env, r: &EpochResult) {
    let mut h = history(env);
    if h.len() >= MAX_HISTORY {
        h.pop_front();
    }
    h.push_back(r.clone());
    set_p(env, &DataKey::History, &h);
}
