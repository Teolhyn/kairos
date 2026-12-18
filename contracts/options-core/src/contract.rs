//! Public entrypoints. Each one authenticates, validates, delegates to
//! `helpers`, moves tokens and emits one event.
use kairos_shared::{
    interfaces::PriceOracleClient,
    math::{self, Rounding},
    types::{FeeConfig, OptionKind, Series, Settlement},
};
use soroban_sdk::{
    contract, contractimpl, panic_with_error, token, Address, BytesN, ContractExecutable, Env, Symbol, Vec,
};

use crate::{
    errors::Error,
    events,
    helpers::{access, ledger, oracle, validation},
    storage,
    types::{Position, PriceSource, SeriesKey, SeriesSpec, SeriesTotals, UnderlyingConfig},
};

/// After this long past expiry without an oracle price, the admin may fix
/// the settlement price by hand. Documented as a trust assumption.
pub const MANUAL_SETTLEMENT_GRACE: u64 = 24 * 3600;

/// Most series returned by one `list_series` call.
pub const MAX_PAGE: u32 = 100;

#[contract]
pub struct OptionsCore;

fn now(env: &Env) -> u64 {
    env.ledger().timestamp()
}

fn overflow(env: &Env) -> ! {
    panic_with_error!(env, Error::MathOverflow)
}

/// Validates and stores a new series. The caller checked roles and duplicates.
fn list(env: &Env, spec: &SeriesSpec) -> u32 {
    let cfg = oracle::config(env, &spec.underlying);
    if !cfg.enabled {
        panic_with_error!(env, Error::UnderlyingDisabled);
    }
    let resolution = oracle::resolution(&PriceOracleClient::new(env, &cfg.oracle));
    validation::validate_listing(env, spec.kind, spec.strike, spec.strike2, spec.expiry, resolution);
    let source = PriceSource { oracle: cfg.oracle.clone(), oracle_asset: cfg.oracle_asset.clone() };
    let collateral_token = match spec.kind {
        OptionKind::Call => cfg.token,
        _ => storage::usdc(env),
    };
    let id = storage::next_series_id(env);
    let series = Series {
        id,
        underlying: spec.underlying.clone(),
        kind: spec.kind,
        strike: spec.strike,
        strike2: spec.strike2,
        expiry: spec.expiry,
        collateral_token,
    };
    storage::set_series(env, &series);
    storage::set_price_source(env, id, &source);
    storage::set_series_key(env, &OptionsCore::series_key(spec), id);
    storage::bump_instance(env);
    events::SeriesCreated {
        series_id: id,
        underlying: spec.underlying.clone(),
        kind: spec.kind,
        strike: spec.strike,
        strike2: spec.strike2,
        expiry: spec.expiry,
    }
    .publish(env);
    id
}

fn settled(env: &Env, id: u32) -> Settlement {
    storage::settlement(env, id).unwrap_or_else(|| panic_with_error!(env, Error::NotSettled))
}

impl OptionsCore {
    fn series_key(spec: &SeriesSpec) -> SeriesKey {
        SeriesKey {
            underlying: spec.underlying.clone(),
            kind: spec.kind,
            strike: spec.strike,
            strike2: spec.strike2,
            expiry: spec.expiry,
        }
    }
}

#[contractimpl]
impl OptionsCore {
    /// `usdc` is the quote and collateral asset for puts and spreads.
    pub fn __constructor(env: Env, admin: Address, usdc: Address, treasury: Address) {
        storage::set_admin(&env, &admin);
        storage::set_usdc(&env, &usdc);
        storage::set_fees(
            &env,
            &FeeConfig { treasury, taker_bps: 30, settlement_bps: 10, vault_performance_bps: 1_000 },
        );
        // Fresh deployments keep every series in `Holding` entries.
        storage::set_holdings_from(&env, 1);
        storage::bump_instance(&env);
    }

    // ---- governance --------------------------------------------------------

    /// Starts a two-step admin transfer.
    pub fn propose_admin(env: Env, new_admin: Address) {
        let current = access::require_admin(&env);
        storage::set_pending_admin(&env, Some(&new_admin));
        events::AdminProposed { current, proposed: new_admin }.publish(&env);
    }

    /// Completes the transfer; signed by the proposed admin.
    pub fn accept_admin(env: Env) {
        let pending = storage::pending_admin(&env).unwrap_or_else(|| panic_with_error!(&env, Error::NoPendingAdmin));
        pending.require_auth();
        storage::set_admin(&env, &pending);
        storage::set_pending_admin(&env, None);
        events::AdminChanged { admin: pending }.publish(&env);
    }

    pub fn set_guardian(env: Env, guardian: Address) {
        access::require_admin(&env);
        storage::set_guardian(&env, &guardian);
    }

    pub fn set_lister(env: Env, lister: Address, enabled: bool) {
        access::require_admin(&env);
        storage::set_lister(&env, &lister, enabled);
    }

    /// Marks contract code as a user account (a smart wallet), so its
    /// instances get a position index. Admin only.
    pub fn set_account_code(env: Env, wasm_hash: BytesN<32>, enabled: bool) {
        access::require_admin(&env);
        storage::set_account_code(&env, &wasm_hash, enabled);
    }

    /// Pauses writing and listing; venues stop matching. Admin or guardian.
    /// Transfers, settlement, redemption and closing stay open while paused.
    pub fn pause(env: Env, caller: Address) {
        access::require_admin_or_guardian(&env, &caller);
        storage::set_paused(&env, true);
        events::PauseChanged { by: caller, paused: true }.publish(&env);
    }

    /// Only the admin can unpause.
    pub fn unpause(env: Env) {
        let admin = access::require_admin(&env);
        storage::set_paused(&env, false);
        events::PauseChanged { by: admin, paused: false }.publish(&env);
    }

    pub fn set_fees(env: Env, fees: FeeConfig) {
        access::require_admin(&env);
        validation::validate_fees(&env, &fees);
        storage::set_fees(&env, &fees);
        events::FeesUpdated { fees }.publish(&env);
    }

    /// Adds or updates an underlying.
    /// Series already listed keep the oracle they were listed with.
    pub fn set_underlying(env: Env, config: UnderlyingConfig) {
        access::require_admin(&env);
        validation::validate_underlying(&env, &config);
        storage::set_underlying(&env, &config);
        storage::bump_instance(&env);
        events::UnderlyingSet {
            symbol: config.symbol,
            token: config.token,
            oracle: config.oracle,
            enabled: config.enabled,
        }
        .publish(&env);
    }

    pub fn upgrade(env: Env, wasm_hash: BytesN<32>) {
        access::require_admin(&env);
        env.deployer().update_current_contract(ContractExecutable::Wasm(wasm_hash));
    }

    /// One-time step after upgrading a core that predates `Holding` entries.
    /// Until it runs, every series uses the legacy entries (so an upgraded
    /// core behaves exactly as before); afterwards series listed so far keep
    /// them and later series use one `Holding` per account. Fresh
    /// deployments start migrated.
    pub fn migrate_holdings(env: Env) -> u32 {
        access::require_admin(&env);
        if storage::holdings_from(&env).is_some() {
            panic_with_error!(&env, Error::AlreadyMigrated);
        }
        let from = storage::series_count(&env) + 1;
        storage::set_holdings_from(&env, from);
        storage::bump_instance(&env);
        from
    }

    // ---- listing -----------------------------------------------------------

    /// Lists a new series. Admin or lister.
    pub fn create_series(
        env: Env,
        caller: Address,
        underlying: Symbol,
        kind: OptionKind,
        strike: i128,
        strike2: i128,
        expiry: u64,
    ) -> u32 {
        access::require_lister(&env, &caller);
        access::require_not_paused(&env);
        let spec = SeriesSpec { underlying, kind, strike, strike2, expiry };
        let key = Self::series_key(&spec);
        if storage::series_by_key(&env, &key).is_some() {
            panic_with_error!(&env, Error::SeriesExists);
        }
        list(&env, &spec)
    }

    /// Lists many series in one call (keepers list whole strike ladders).
    /// Already-listed specs are skipped and their existing id returned.
    pub fn create_series_batch(env: Env, caller: Address, specs: Vec<SeriesSpec>) -> Vec<u32> {
        access::require_lister(&env, &caller);
        access::require_not_paused(&env);
        if specs.len() > MAX_PAGE {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        let mut ids = Vec::new(&env);
        for spec in specs.iter() {
            let id = match storage::series_by_key(&env, &Self::series_key(&spec)) {
                Some(id) => id,
                None => list(&env, &spec),
            };
            ids.push_back(id);
        }
        ids
    }

    // ---- trading primitives ------------------------------------------------

    /// Locks the writer's collateral and mints `amount` longs to `long_to`
    /// and `amount` shorts to `writer`. Returns the collateral taken.
    pub fn write(env: Env, writer: Address, series_id: u32, amount: i128, long_to: Address) -> i128 {
        writer.require_auth();
        access::require_not_paused(&env);
        validation::require_positive(&env, amount);
        let s = validation::load_series(&env, series_id);
        validation::require_live(&env, &s);

        let collateral =
            math::collateral_required(s.kind, s.strike, s.strike2, amount).unwrap_or_else(|| overflow(&env));
        token::TokenClient::new(&env, &s.collateral_token).transfer(
            &writer,
            env.current_contract_address(),
            &collateral,
        );
        ledger::mint(&env, series_id, &writer, &long_to, amount, collateral);
        storage::bump_instance(&env);
        events::Written { series_id, writer, long_to, amount, collateral }.publish(&env);
        collateral
    }

    /// Moves longs. Venue contracts call this inside the user's auth tree.
    /// Not paused: venues gate new trades themselves, and escrow refunds
    /// must keep working during a pause.
    pub fn transfer(env: Env, from: Address, to: Address, series_id: u32, amount: i128) {
        from.require_auth();
        validation::require_positive(&env, amount);
        if from == to {
            panic_with_error!(&env, Error::SelfTransfer);
        }
        validation::load_series(&env, series_id);
        ledger::move_long(&env, series_id, &from, &to, amount);
        storage::bump_instance(&env);
        events::Transferred { series_id, from, to, amount }.publish(&env);
    }

    /// Burns `amount` longs and shorts held by `owner` before settlement and
    /// releases the matching share of the owner's collateral.
    pub fn close(env: Env, owner: Address, series_id: u32, amount: i128) -> i128 {
        owner.require_auth();
        validation::require_positive(&env, amount);
        let s = validation::load_series(&env, series_id);
        if storage::settlement(&env, series_id).is_some() {
            panic_with_error!(&env, Error::AlreadySettled);
        }
        let short = storage::short(&env, series_id, &owner);
        if short < amount {
            panic_with_error!(&env, Error::InsufficientShort);
        }
        let collateral = storage::writer_collateral(&env, series_id, &owner);
        // Pro-rata, rounded down: what stays behind always covers the rest.
        let released = math::mul_div(collateral, amount, short, Rounding::Down).unwrap_or_else(|| overflow(&env));

        ledger::burn_long(&env, series_id, &owner, amount);
        ledger::burn_short(&env, series_id, &owner, amount, released, released);
        storage::unindex_if_empty(&env, &owner, series_id);
        storage::bump_instance(&env);
        token::TokenClient::new(&env, &s.collateral_token).transfer(
            &env.current_contract_address(),
            &owner,
            &released,
        );
        events::Closed { series_id, owner, amount, collateral_released: released }.publish(&env);
        released
    }

    // ---- settlement (never paused) ------------------------------------------

    /// Fixes the settlement price from the oracle. Anyone may call it once
    /// the series has expired.
    pub fn settle_series(env: Env, series_id: u32) -> Settlement {
        let s = validation::load_series(&env, series_id);
        validation::require_expired(&env, &s);
        if storage::settlement(&env, series_id).is_some() {
            panic_with_error!(&env, Error::AlreadySettled);
        }
        let price = oracle::price_at(&env, &oracle::source(&env, &s), s.expiry);
        let settlement = Settlement { price, settled_at: now(&env), manual: false };
        storage::set_settlement(&env, series_id, &settlement);
        storage::bump_instance(&env);
        events::SeriesSettled { series_id, price, manual: false }.publish(&env);
        settlement
    }

    /// Admin fallback when the oracle has no record for the expiry. Only
    /// allowed `MANUAL_SETTLEMENT_GRACE` after expiry, and only while the
    /// series' oracle still has no usable price for it.
    pub fn set_settlement_price(env: Env, series_id: u32, price: i128) -> Settlement {
        access::require_admin(&env);
        let s = validation::load_series(&env, series_id);
        if now(&env) < s.expiry + MANUAL_SETTLEMENT_GRACE {
            panic_with_error!(&env, Error::GraceNotElapsed);
        }
        if storage::settlement(&env, series_id).is_some() {
            panic_with_error!(&env, Error::AlreadySettled);
        }
        if price <= 0 {
            panic_with_error!(&env, Error::InvalidPrice);
        }
        if oracle::try_price_at(&env, &oracle::source(&env, &s), s.expiry).is_some() {
            panic_with_error!(&env, Error::OraclePriceAvailable);
        }
        let settlement = Settlement { price, settled_at: now(&env), manual: true };
        storage::set_settlement(&env, series_id, &settlement);
        events::SeriesSettled { series_id, price, manual: true }.publish(&env);
        settlement
    }

    /// Pays the holder the intrinsic value of all its longs, minus the
    /// settlement fee. Returns the net payout.
    pub fn redeem(env: Env, holder: Address, series_id: u32) -> i128 {
        holder.require_auth();
        let s = validation::load_series(&env, series_id);
        let st = settled(&env, series_id);
        let amount = storage::long(&env, series_id, &holder);
        if amount == 0 {
            panic_with_error!(&env, Error::InsufficientLong);
        }
        let gross = math::payoff(s.kind, s.strike, s.strike2, st.price, amount, Rounding::Down)
            .unwrap_or_else(|| overflow(&env));
        let fees = storage::fees(&env);
        let fee = math::fee(gross, fees.settlement_bps).unwrap_or_else(|| overflow(&env)).min(gross);
        let net = gross - fee;

        ledger::burn_long(&env, series_id, &holder, amount);
        ledger::pay_out(&env, series_id, gross);
        storage::unindex_if_empty(&env, &holder, series_id);
        storage::bump_instance(&env);
        let tok = token::TokenClient::new(&env, &s.collateral_token);
        let this = env.current_contract_address();
        if net > 0 {
            tok.transfer(&this, &holder, &net);
        }
        if fee > 0 {
            tok.transfer(&this, &fees.treasury, &fee);
        }
        events::Redeemed { series_id, holder, amount, payout: net, fee }.publish(&env);
        net
    }

    /// Returns a writer's collateral minus what its shorts owe the longs.
    pub fn settle_short(env: Env, writer: Address, series_id: u32) -> i128 {
        writer.require_auth();
        let s = validation::load_series(&env, series_id);
        let st = settled(&env, series_id);
        let amount = storage::short(&env, series_id, &writer);
        if amount == 0 {
            panic_with_error!(&env, Error::InsufficientShort);
        }
        let collateral = storage::writer_collateral(&env, series_id, &writer);
        // Rounded up: writers owe at least what holders are paid.
        let owed = math::payoff(s.kind, s.strike, s.strike2, st.price, amount, Rounding::Up)
            .unwrap_or_else(|| overflow(&env));
        let returned = collateral.checked_sub(owed).filter(|r| *r >= 0).unwrap_or_else(|| overflow(&env));

        ledger::burn_short(&env, series_id, &writer, amount, collateral, returned);
        storage::unindex_if_empty(&env, &writer, series_id);
        storage::bump_instance(&env);
        if returned > 0 {
            token::TokenClient::new(&env, &s.collateral_token).transfer(
                &env.current_contract_address(),
                &writer,
                &returned,
            );
        }
        events::ShortSettled { series_id, writer, amount, collateral_returned: returned }.publish(&env);
        returned
    }

    // ---- views -------------------------------------------------------------

    pub fn admin(env: Env) -> Address {
        storage::admin(&env)
    }

    pub fn guardian(env: Env) -> Option<Address> {
        storage::guardian(&env)
    }

    pub fn is_account_code(env: Env, wasm_hash: BytesN<32>) -> bool {
        storage::is_account_code(&env, &wasm_hash)
    }

    pub fn is_lister(env: Env, who: Address) -> bool {
        who == storage::admin(&env) || storage::is_lister(&env, &who)
    }

    pub fn is_paused(env: Env) -> bool {
        storage::is_paused(&env)
    }

    pub fn usdc(env: Env) -> Address {
        storage::usdc(&env)
    }

    pub fn fees(env: Env) -> FeeConfig {
        storage::fees(&env)
    }

    pub fn underlyings(env: Env) -> Vec<UnderlyingConfig> {
        let mut out = Vec::new(&env);
        for sym in storage::underlyings(&env).iter() {
            if let Some(cfg) = storage::underlying(&env, &sym) {
                out.push_back(cfg);
            }
        }
        out
    }

    /// Current oracle price in USDC (7 decimals), rejected if stale.
    pub fn spot(env: Env, underlying: Symbol) -> i128 {
        let cfg = oracle::config(&env, &underlying);
        oracle::spot(&env, &cfg)
    }

    pub fn get_series(env: Env, series_id: u32) -> Series {
        validation::load_series(&env, series_id)
    }

    pub fn series_count(env: Env) -> u32 {
        storage::series_count(&env)
    }

    /// Series with ids in `[start, start + limit)`, limit capped at `MAX_PAGE`.
    pub fn list_series(env: Env, start: u32, limit: u32) -> Vec<Series> {
        let mut out = Vec::new(&env);
        let end = storage::series_count(&env);
        let mut id = start.max(1);
        while id <= end && out.len() < limit.min(MAX_PAGE) {
            if let Some(s) = storage::series(&env, id) {
                out.push_back(s);
            }
            id += 1;
        }
        out
    }

    pub fn totals(env: Env, series_id: u32) -> SeriesTotals {
        storage::totals(&env, series_id)
    }

    /// The oracle and asset the series settles against.
    pub fn price_source(env: Env, series_id: u32) -> PriceSource {
        oracle::source(&env, &validation::load_series(&env, series_id))
    }

    pub fn settlement(env: Env, series_id: u32) -> Option<Settlement> {
        storage::settlement(&env, series_id)
    }

    pub fn long_balance(env: Env, series_id: u32, holder: Address) -> i128 {
        storage::long(&env, series_id, &holder)
    }

    pub fn short_balance(env: Env, series_id: u32, writer: Address) -> i128 {
        storage::short(&env, series_id, &writer)
    }

    pub fn writer_collateral(env: Env, series_id: u32, writer: Address) -> i128 {
        storage::writer_collateral(&env, series_id, &writer)
    }

    /// Every indexed series where `owner` holds longs or shorts.
    pub fn positions(env: Env, owner: Address) -> Vec<Position> {
        let mut out = Vec::new(&env);
        for id in storage::position_ids(&env, &owner).iter() {
            let h = storage::holding(&env, id, &owner);
            out.push_back(Position { series_id: id, long: h.long, short: h.short, collateral: h.collateral });
        }
        out
    }

    /// Collateral `write` would take for `amount` options.
    pub fn collateral_required(env: Env, series_id: u32, amount: i128) -> i128 {
        let s = validation::load_series(&env, series_id);
        math::collateral_required(s.kind, s.strike, s.strike2, amount).unwrap_or_else(|| overflow(&env))
    }

    /// Gross payout of `amount` longs at the fixed settlement price.
    pub fn payout_preview(env: Env, series_id: u32, amount: i128) -> i128 {
        let s = validation::load_series(&env, series_id);
        let st = settled(&env, series_id);
        math::payoff(s.kind, s.strike, s.strike2, st.price, amount, Rounding::Down).unwrap_or_else(|| overflow(&env))
    }
}
