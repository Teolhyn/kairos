//! Role checks.
use soroban_sdk::{panic_with_error, Address, Env};

use crate::{errors::Error, storage};

/// Requires the admin's signature.
pub fn require_admin(env: &Env) -> Address {
    let admin = storage::admin(env);
    admin.require_auth();
    admin
}

/// Requires `caller`'s signature and that it is the admin or a lister.
pub fn require_lister(env: &Env, caller: &Address) {
    caller.require_auth();
    if *caller != storage::admin(env) && !storage::is_lister(env, caller) {
        panic_with_error!(env, Error::Unauthorized);
    }
}

/// Requires `caller`'s signature and that it is the admin or the guardian.
pub fn require_admin_or_guardian(env: &Env, caller: &Address) {
    caller.require_auth();
    let is_guardian = storage::guardian(env).is_some_and(|g| g == *caller);
    if *caller != storage::admin(env) && !is_guardian {
        panic_with_error!(env, Error::Unauthorized);
    }
}

/// Fails while the venue is paused. Settlement paths never call this.
pub fn require_not_paused(env: &Env) {
    if storage::is_paused(env) {
        panic_with_error!(env, Error::Paused);
    }
}
