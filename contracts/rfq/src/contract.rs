use kairos_shared::{interfaces::OptionsCoreClient, types::Quote};
use soroban_sdk::{
    contract, contractimpl, panic_with_error, Address, BytesN, ContractExecutable, Env, IntoVal, Vec,
};

use crate::{
    errors::Error,
    events,
    helpers::{settle, validation},
    storage::{self, RfqStats},
};

#[contract]
pub struct Rfq;

#[contractimpl]
impl Rfq {
    /// USDC (from the core) is always an allowed premium token.
    pub fn __constructor(env: Env, admin: Address, core: Address) {
        storage::init(&env, &admin, &core);
        let usdc = OptionsCoreClient::new(&env, &core).usdc();
        storage::set_premium_tokens(&env, &Vec::from_array(&env, [usdc]));
        storage::bump_instance(&env);
    }

    /// Fills a maker's quote. Both the maker (for exactly `quote`) and the
    /// taker must authorize. Returns the protocol fee charged.
    pub fn execute(env: Env, quote: Quote, taker: Address) -> i128 {
        // Checked before auth: one address cannot authorize twice in a frame.
        if quote.maker == taker {
            panic_with_error!(&env, Error::SelfTrade);
        }
        quote.maker.require_auth_for_args((quote.clone(),).into_val(&env));
        taker.require_auth();

        let core = OptionsCoreClient::new(&env, &storage::core(&env));
        validation::validate(&env, &core, &quote, &taker);
        storage::mark_used(&env, &quote.maker, quote.id);

        settle::deliver_legs(&core, &quote, &taker);
        let fees = core.fees();
        let fee = settle::pay_premium(&env, &quote, &taker, fees.taker_bps, &fees.treasury);

        let mut stats = storage::stats(&env);
        stats.fills += 1;
        stats.legs += quote.legs.len() as u64;
        if quote.premium_token == core.usdc() {
            stats.usdc_premium += quote.premium.abs();
        }
        storage::set_stats(&env, &stats);
        storage::bump_instance(&env);

        events::QuoteFilled {
            maker: quote.maker,
            taker,
            quote_id: quote.id,
            legs: quote.legs.len(),
            premium_token: quote.premium_token,
            premium: quote.premium,
            fee,
        }
        .publish(&env);
        fee
    }

    /// Voids a quote the maker already signed.
    pub fn cancel_quote(env: Env, maker: Address, quote_id: u64) {
        maker.require_auth();
        if storage::is_used(&env, &maker, quote_id) {
            panic_with_error!(&env, Error::QuoteUsed);
        }
        storage::mark_cancelled(&env, &maker, quote_id);
        events::QuoteCancelled { maker, quote_id }.publish(&env);
    }

    // ---- admin ---------------------------------------------------------------

    pub fn set_premium_token(env: Env, token: Address, allowed: bool) {
        storage::admin(&env).require_auth();
        let mut all = storage::premium_tokens(&env);
        match (all.first_index_of(&token), allowed) {
            (None, true) => all.push_back(token.clone()),
            (Some(i), false) => {
                all.remove(i);
            }
            _ => {}
        }
        storage::set_premium_tokens(&env, &all);
        events::PremiumTokenSet { token, allowed }.publish(&env);
    }

    pub fn upgrade(env: Env, wasm_hash: BytesN<32>) {
        storage::admin(&env).require_auth();
        env.deployer().update_current_contract(ContractExecutable::Wasm(wasm_hash));
    }

    // ---- views ---------------------------------------------------------------

    pub fn admin(env: Env) -> Address {
        storage::admin(&env)
    }

    pub fn core(env: Env) -> Address {
        storage::core(&env)
    }

    pub fn premium_tokens(env: Env) -> Vec<Address> {
        storage::premium_tokens(&env)
    }

    pub fn is_used(env: Env, maker: Address, quote_id: u64) -> bool {
        storage::is_used(&env, &maker, quote_id)
    }

    pub fn stats(env: Env) -> RfqStats {
        storage::stats(&env)
    }
}
