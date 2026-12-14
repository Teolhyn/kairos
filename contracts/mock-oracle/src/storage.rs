use kairos_shared::{
    ttl::{INSTANCE_BUMP, INSTANCE_THRESHOLD, PERSISTENT_BUMP, PERSISTENT_THRESHOLD},
    types::{Asset, PriceData},
};
use soroban_sdk::{contracttype, Address, Env, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    // instance
    Admin,
    Decimals,
    Resolution,
    Assets,
    // persistent
    Last(Asset),
    Record(Asset, u64),
}

pub fn bump_instance(env: &Env) {
    env.storage().instance().extend_ttl(INSTANCE_THRESHOLD, INSTANCE_BUMP);
}

pub fn admin(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Admin).unwrap()
}

pub fn set_admin(env: &Env, admin: &Address) {
    env.storage().instance().set(&DataKey::Admin, admin);
}

pub fn decimals(env: &Env) -> u32 {
    env.storage().instance().get(&DataKey::Decimals).unwrap()
}

pub fn set_decimals(env: &Env, d: u32) {
    env.storage().instance().set(&DataKey::Decimals, &d);
}

pub fn resolution(env: &Env) -> u32 {
    env.storage().instance().get(&DataKey::Resolution).unwrap()
}

pub fn set_resolution(env: &Env, r: u32) {
    env.storage().instance().set(&DataKey::Resolution, &r);
}

pub fn assets(env: &Env) -> Vec<Asset> {
    env.storage().instance().get(&DataKey::Assets).unwrap_or(Vec::new(env))
}

pub fn add_asset(env: &Env, asset: &Asset) {
    let mut all = assets(env);
    if !all.contains(asset) {
        all.push_back(asset.clone());
        env.storage().instance().set(&DataKey::Assets, &all);
    }
}

pub fn last(env: &Env, asset: &Asset) -> Option<PriceData> {
    let key = DataKey::Last(asset.clone());
    let v = env.storage().persistent().get(&key);
    if v.is_some() {
        env.storage().persistent().extend_ttl(&key, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
    }
    v
}

pub fn record(env: &Env, asset: &Asset, ts: u64) -> Option<PriceData> {
    env.storage().persistent().get(&DataKey::Record(asset.clone(), ts))
}

/// Stores `data` as both the latest price and a history record.
pub fn put(env: &Env, asset: &Asset, data: &PriceData) {
    let last = DataKey::Last(asset.clone());
    env.storage().persistent().set(&last, data);
    env.storage().persistent().extend_ttl(&last, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
    put_record(env, asset, data);
}

/// Stores `data` as a history record only.
pub fn put_record(env: &Env, asset: &Asset, data: &PriceData) {
    let rec = DataKey::Record(asset.clone(), data.timestamp);
    env.storage().persistent().set(&rec, data);
    env.storage().persistent().extend_ttl(&rec, PERSISTENT_THRESHOLD, PERSISTENT_BUMP);
}
