use kairos_shared::types::{Asset, PriceData};
use soroban_sdk::{contract, contractimpl, panic_with_error, Address, Env, Vec};

use crate::{errors::Error, events::PriceSet, storage};

#[contract]
pub struct MockOracle;

fn bucket(env: &Env, ts: u64) -> u64 {
    let res = storage::resolution(env) as u64;
    ts - ts % res
}

#[contractimpl]
impl MockOracle {
    pub fn __constructor(env: Env, admin: Address, decimals: u32, resolution: u32) {
        storage::set_admin(&env, &admin);
        storage::set_decimals(&env, decimals);
        storage::set_resolution(&env, resolution.max(1));
    }

    /// Records `price` for the resolution bucket containing `timestamp`.
    /// Backfilling older buckets is allowed; `lastprice` only moves forward.
    pub fn set_price(env: Env, asset: Asset, price: i128, timestamp: u64) {
        storage::admin(&env).require_auth();
        if price <= 0 {
            panic_with_error!(&env, Error::InvalidPrice);
        }
        if timestamp > env.ledger().timestamp() {
            panic_with_error!(&env, Error::InvalidTimestamp);
        }
        let data = PriceData { price, timestamp: bucket(&env, timestamp) };
        let newer = storage::last(&env, &asset).is_none_or(|l| l.timestamp <= data.timestamp);
        if newer {
            storage::put(&env, &asset, &data);
        } else {
            storage::put_record(&env, &asset, &data);
        }
        storage::add_asset(&env, &asset);
        storage::bump_instance(&env);
        PriceSet { asset, price, timestamp: data.timestamp }.publish(&env);
    }

    // ---- SEP-40 -------------------------------------------------------------

    pub fn decimals(env: Env) -> u32 {
        storage::decimals(&env)
    }

    pub fn resolution(env: Env) -> u32 {
        storage::resolution(&env)
    }

    pub fn assets(env: Env) -> Vec<Asset> {
        storage::assets(&env)
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        storage::last(&env, &asset)
    }

    /// Price recorded for the bucket containing `timestamp`, like Reflector.
    pub fn price(env: Env, asset: Asset, timestamp: u64) -> Option<PriceData> {
        storage::record(&env, &asset, bucket(&env, timestamp))
    }

    /// Records of the last `records` buckets up to the latest price, most
    /// recent first, skipping buckets without one (like Reflector).
    pub fn prices(env: Env, asset: Asset, records: u32) -> Option<Vec<PriceData>> {
        let last = storage::last(&env, &asset)?;
        let res = storage::resolution(&env) as u64;
        let mut out = Vec::new(&env);
        for i in 0..records as u64 {
            let Some(ts) = last.timestamp.checked_sub(i * res) else { break };
            if let Some(d) = storage::record(&env, &asset, ts) {
                out.push_back(d);
            }
        }
        if out.is_empty() {
            None
        } else {
            Some(out)
        }
    }
}
