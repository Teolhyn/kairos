//! Writes and sells the round's options through the RFQ in one call.
use kairos_shared::{
    interfaces::RfqClient,
    types::{Quote, Series},
};
use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    token, vec, Env, IntoVal, Symbol,
};

use crate::types::VaultConfig;

/// Sells `amount` options of `series` to the quote's maker.
///
/// The RFQ calls `core.write(vault, ...)`, which pulls `collateral` from the
/// vault. Neither call is made by the vault directly, so the vault
/// pre-authorizes exactly that write and that transfer. Returns the asset
/// the vault actually received (premium net of the RFQ taker fee).
pub fn sell(env: &Env, cfg: &VaultConfig, series: &Series, amount: i128, collateral: i128, quote: &Quote) -> i128 {
    let vault = env.current_contract_address();
    let maker = quote.maker.clone();
    let tok = token::TokenClient::new(env, &cfg.asset);
    let before = tok.balance(&vault);
    // Pre-authorizations apply to the very next contract call: nothing may
    // sit between this and `execute`.
    env.authorize_as_current_contract(vec![
        env,
        InvokerContractAuthEntry::Contract(SubContractInvocation {
            context: ContractContext {
                contract: cfg.core.clone(),
                fn_name: Symbol::new(env, "write"),
                args: (vault.clone(), series.id, amount, maker).into_val(env),
            },
            sub_invocations: vec![
                env,
                InvokerContractAuthEntry::Contract(SubContractInvocation {
                    context: ContractContext {
                        contract: cfg.asset.clone(),
                        fn_name: Symbol::new(env, "transfer"),
                        args: (vault.clone(), cfg.core.clone(), collateral).into_val(env),
                    },
                    sub_invocations: vec![env],
                }),
            ],
        }),
    ]);
    RfqClient::new(env, &cfg.rfq).execute(quote, &vault);
    tok.balance(&vault) - before + collateral
}
