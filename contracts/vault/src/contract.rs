use kairos_shared::{
    interfaces::OptionsCoreClient,
    math::{self, Rounding},
    types::{OptionKind, Quote},
    SCALE,
};
use soroban_sdk::{
    contract, contractimpl, panic_with_error, token, Address, BytesN, ContractExecutable, Env, String, Symbol, Vec,
};

use crate::{
    errors::Error,
    events,
    helpers::{accounting, guards, sale},
    storage::{self, State},
    types::{
        EpochResult, PendingDeposit, Round, Snapshot, UserPosition, VaultConfig, VaultInfo, VaultParams, WithdrawRequest,
    },
};

#[contract]
pub struct OptionVault;

fn overflow(env: &Env) -> ! {
    panic_with_error!(env, Error::MathOverflow)
}

fn require_positive(env: &Env, amount: i128) {
    if amount <= 0 {
        panic_with_error!(env, Error::InvalidAmount);
    }
}

fn asset(env: &Env) -> token::TokenClient<'_> {
    token::TokenClient::new(env, &storage::config(env).asset)
}

fn core(env: &Env) -> OptionsCoreClient<'_> {
    OptionsCoreClient::new(env, &storage::config(env).core)
}

/// Pays a processed withdrawal, if any. Returns the amount paid.
fn pay_claim(env: &Env, state: &mut State, user: &Address) -> i128 {
    let amount = accounting::claimable(env, state, user);
    if storage::withdrawal(env, user).is_some_and(|w| w.epoch < state.epoch) {
        storage::set_withdrawal(env, user, None);
        state.reserved -= amount;
        if amount > 0 {
            asset(env).transfer(&env.current_contract_address(), user, &amount);
        }
        events::Claimed { user: user.clone(), assets: amount }.publish(env);
    }
    amount
}

#[contractimpl]
impl OptionVault {
    #[allow(clippy::too_many_arguments)]
    pub fn __constructor(
        env: Env,
        admin: Address,
        keeper: Address,
        core: Address,
        rfq: Address,
        name: String,
        underlying: Symbol,
        kind: OptionKind,
        asset: Address,
        params: VaultParams,
    ) {
        guards::check_params(&env, kind, &params);
        storage::set_admin(&env, &admin);
        storage::set_keeper(&env, &keeper);
        storage::set_config(&env, &VaultConfig { name, underlying, kind, asset, core, rfq });
        storage::set_params(&env, &params);
        storage::bump_instance(&env);
    }

    // ---- depositors ----------------------------------------------------------

    /// Deposits `amount` of the vault asset. Minted at once while the vault
    /// is idle; queued for the round's end while a round is live.
    pub fn deposit(env: Env, user: Address, amount: i128) -> i128 {
        user.require_auth();
        require_positive(&env, amount);
        let mut state = storage::state(&env);
        let params = storage::params(&env);
        if state.total_assets + state.pending_total + amount > params.deposit_cap {
            panic_with_error!(&env, Error::CapExceeded);
        }
        asset(&env).transfer(&user, env.current_contract_address(), &amount);
        accounting::sync_user(&env, &state, &user);

        let queued = storage::round(&env).is_some();
        let minted = if queued {
            let prev = storage::deposit(&env, &user).map(|d| d.amount).unwrap_or(0);
            storage::set_deposit(&env, &user, Some(&PendingDeposit { epoch: state.epoch, amount: prev + amount }));
            state.pending_total += amount;
            0
        } else {
            let minted = accounting::to_shares(&env, amount, &accounting::pool(&state));
            storage::set_shares(&env, &user, storage::shares(&env, &user) + minted);
            state.total_assets += amount;
            state.total_shares += minted;
            minted
        };
        storage::set_state(&env, &state);
        storage::bump_instance(&env);
        events::Deposited { user, amount, shares: minted, queued }.publish(&env);
        minted
    }

    /// Returns a deposit still waiting for the current round to end.
    pub fn cancel_deposit(env: Env, user: Address) -> i128 {
        user.require_auth();
        let mut state = storage::state(&env);
        let d = match storage::deposit(&env, &user) {
            Some(d) if d.epoch == state.epoch => d,
            _ => panic_with_error!(&env, Error::NoPendingDeposit),
        };
        storage::set_deposit(&env, &user, None);
        state.pending_total -= d.amount;
        storage::set_state(&env, &state);
        asset(&env).transfer(&env.current_contract_address(), &user, &d.amount);
        events::DepositCancelled { user, amount: d.amount }.publish(&env);
        d.amount
    }

    /// Redeems `shares`. Paid at once while idle (returns the assets);
    /// queued while a round is live (returns 0, `claim` after settlement).
    pub fn withdraw(env: Env, user: Address, shares: i128) -> i128 {
        user.require_auth();
        require_positive(&env, shares);
        let mut state = storage::state(&env);
        accounting::sync_user(&env, &state, &user);
        pay_claim(&env, &mut state, &user);
        let held = storage::shares(&env, &user);
        if held < shares {
            panic_with_error!(&env, Error::InsufficientShares);
        }
        storage::set_shares(&env, &user, held - shares);

        let queued = storage::round(&env).is_some();
        let paid = if queued {
            let prev = storage::withdrawal(&env, &user).map(|w| w.shares).unwrap_or(0);
            storage::set_withdrawal(
                &env,
                &user,
                Some(&WithdrawRequest { epoch: state.epoch, shares: prev + shares }),
            );
            state.queued_shares += shares;
            0
        } else {
            let assets = accounting::to_assets(&env, shares, &accounting::pool(&state));
            state.total_assets -= assets;
            state.total_shares -= shares;
            if assets > 0 {
                asset(&env).transfer(&env.current_contract_address(), &user, &assets);
            }
            assets
        };
        storage::set_state(&env, &state);
        events::Withdrawn { user, shares, assets: paid, queued }.publish(&env);
        paid
    }

    /// Pays out a withdrawal processed at a round's end.
    pub fn claim(env: Env, user: Address) -> i128 {
        user.require_auth();
        let mut state = storage::state(&env);
        if !storage::withdrawal(&env, &user).is_some_and(|w| w.epoch < state.epoch) {
            panic_with_error!(&env, Error::NothingToClaim);
        }
        let paid = pay_claim(&env, &mut state, &user);
        storage::set_state(&env, &state);
        paid
    }

    // ---- rounds --------------------------------------------------------------

    /// Opens a round: writes options on `series_id` with all shareholder
    /// assets and sells them to the maker of `quote`. Keeper only.
    pub fn roll(env: Env, series_id: u32, quote: Quote) -> Round {
        storage::keeper(&env).require_auth();
        if storage::round(&env).is_some() {
            panic_with_error!(&env, Error::RoundActive);
        }
        let cfg = storage::config(&env);
        let params = storage::params(&env);
        let core = core(&env);
        let series = core.get_series(&series_id);
        guards::check_series(&env, &cfg, &params, &series, core.spot(&cfg.underlying));

        let mut state = storage::state(&env);
        let amount = match cfg.kind {
            OptionKind::Call => state.total_assets,
            _ => math::mul_div(state.total_assets, SCALE, series.strike, Rounding::Down)
                .unwrap_or_else(|| overflow(&env)),
        };
        if amount <= 0 {
            panic_with_error!(&env, Error::NothingToDeploy);
        }
        let collateral = core.collateral_required(&series_id, &amount);
        let vault = env.current_contract_address();
        guards::check_quote(&env, &cfg, &params, &quote, &vault, series_id, amount, collateral);

        let received = sale::sell(&env, &cfg, &series, amount, collateral, &quote);
        let fees = core.fees();
        let perf = math::fee(received, fees.vault_performance_bps).unwrap_or_else(|| overflow(&env)).min(received);
        if perf > 0 {
            asset(&env).transfer(&vault, &fees.treasury, &perf);
        }
        let premium = received - perf;
        state.total_assets += premium;

        let round = Round {
            index: state.rounds_completed + 1,
            series_id,
            strike: series.strike,
            expiry: series.expiry,
            amount,
            collateral,
            premium,
            started_at: env.ledger().timestamp(),
        };
        storage::set_state(&env, &state);
        storage::set_round(&env, Some(&round));
        storage::bump_instance(&env);
        events::RoundOpened { index: round.index, series_id, amount, collateral, premium, performance_fee: perf }
            .publish(&env);
        round
    }

    /// Settles the expired round (fixing the oracle price if nobody has),
    /// books its result and processes queued deposits and withdrawals.
    /// Anyone may call it.
    pub fn settle_round(env: Env) -> EpochResult {
        let round = storage::round(&env).unwrap_or_else(|| panic_with_error!(&env, Error::NoRound));
        if env.ledger().timestamp() < round.expiry {
            panic_with_error!(&env, Error::RoundNotExpired);
        }
        let core = core(&env);
        let settlement = match core.settlement(&round.series_id) {
            Some(s) => s,
            None => core.settle_series(&round.series_id),
        };
        let returned = core.settle_short(&env.current_contract_address(), &round.series_id);
        let loss = round.collateral - returned;

        let mut state = storage::state(&env);
        // pps at open: assets before the premium was added.
        let start_pool = Snapshot { assets: state.total_assets - round.premium, shares: state.total_shares };
        state.total_assets -= loss;
        let result = EpochResult {
            index: round.index,
            series_id: round.series_id,
            strike: round.strike,
            settlement_price: settlement.price,
            started_at: round.started_at,
            expiry: round.expiry,
            collateral: round.collateral,
            premium: round.premium,
            loss,
            pps_start: accounting::pps(&env, &start_pool),
            pps_end: accounting::pps(&env, &accounting::pool(&state)),
        };
        state.rounds_completed += 1;
        accounting::process_boundary(&env, &mut state);
        storage::set_state(&env, &state);
        storage::set_round(&env, None);
        storage::push_history(&env, &result);
        storage::bump_instance(&env);
        events::RoundSettled {
            index: round.index,
            series_id: round.series_id,
            settlement_price: settlement.price,
            loss,
            pps: result.pps_end,
        }
        .publish(&env);
        result
    }

    // ---- admin ---------------------------------------------------------------

    pub fn set_keeper(env: Env, keeper: Address) {
        storage::admin(&env).require_auth();
        storage::set_keeper(&env, &keeper);
    }

    pub fn set_params(env: Env, params: VaultParams) {
        storage::admin(&env).require_auth();
        guards::check_params(&env, storage::config(&env).kind, &params);
        storage::set_params(&env, &params);
    }

    pub fn upgrade(env: Env, wasm_hash: BytesN<32>) {
        storage::admin(&env).require_auth();
        env.deployer().update_current_contract(ContractExecutable::Wasm(wasm_hash));
    }

    // ---- views ---------------------------------------------------------------

    pub fn info(env: Env) -> VaultInfo {
        let s = storage::state(&env);
        VaultInfo {
            config: storage::config(&env),
            params: storage::params(&env),
            keeper: storage::keeper(&env),
            epoch: s.epoch,
            total_assets: s.total_assets,
            total_shares: s.total_shares,
            pending_deposits: s.pending_total,
            queued_shares: s.queued_shares,
            reserved: s.reserved,
            pps: accounting::pps(&env, &accounting::pool(&s)),
            round_active: storage::round(&env).is_some(),
            rounds_completed: s.rounds_completed,
        }
    }

    pub fn position(env: Env, user: Address) -> UserPosition {
        let s = storage::state(&env);
        let shares = storage::shares(&env, &user) + accounting::converted_deposit(&env, &s, &user);
        let pending_deposit = match storage::deposit(&env, &user) {
            Some(d) if d.epoch == s.epoch => d.amount,
            _ => 0,
        };
        let queued_shares = match storage::withdrawal(&env, &user) {
            Some(w) if w.epoch == s.epoch => w.shares,
            _ => 0,
        };
        UserPosition {
            shares,
            assets: accounting::to_assets(&env, shares, &accounting::pool(&s)),
            pending_deposit,
            queued_shares,
            claimable: accounting::claimable(&env, &s, &user),
        }
    }

    /// The live round, if any.
    pub fn round(env: Env) -> Option<Round> {
        storage::round(&env)
    }

    pub fn history(env: Env) -> Vec<EpochResult> {
        storage::history(&env)
    }
}

