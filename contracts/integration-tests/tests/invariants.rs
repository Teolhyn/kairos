//! Randomized stress test of the core ledger (seeded, deterministic).
//!
//! Invariants checked after every step:
//! - before settlement, total longs == total shorts for each series;
//! - the core's token balance equals the sum of all series' collateral;
//! - after everyone exits, at most rounding dust remains.
use integration_tests::{Venue, EXPIRY, ONE};
use kairos_shared::types::OptionKind;
use soroban_sdk::{token::TokenClient, Address};

struct Rng(u64);
impl Rng {
    fn next(&mut self, m: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % m
    }
}

fn collateral_of(v: &Venue, ids: &[u32], token: &TokenClient) -> i128 {
    ids.iter()
        .filter(|id| v.core.get_series(id).collateral_token == token.address)
        .map(|id| v.core.totals(id).collateral)
        .sum()
}

#[test]
fn random_ledger_activity_stays_solvent() {
    for seed in [7u64, 42, 1_234_567] {
        let v = Venue::deploy();
        let mut rng = Rng(seed);
        let ids = [
            v.list("XLM", OptionKind::Call, 25 * ONE / 100, 0),
            v.list("XLM", OptionKind::Put, 23 * ONE / 100, 0),
            v.list("BTC", OptionKind::PutSpread, 90_000 * ONE, 97_000 * ONE),
            v.list("BTC", OptionKind::CallSpread, 101_000 * ONE, 104_500 * ONE),
        ];
        let users: std::vec::Vec<Address> = (0..6).map(|_| v.account(10_000_000, 10_000_000, 0)).collect();

        for _ in 0..120 {
            let id = ids[rng.next(4) as usize];
            let a = &users[rng.next(6) as usize];
            let b = &users[rng.next(6) as usize];
            let amount = (rng.next(50 * ONE as u64) + 1) as i128;
            match rng.next(3) {
                0 => {
                    v.core.write(a, &id, &amount, b);
                }
                1 if a != b => {
                    let bal = v.core.long_balance(&id, a);
                    if bal > 0 {
                        v.core.transfer(a, b, &id, &(bal.min(amount)));
                    }
                }
                _ => {
                    let n = v.core.long_balance(&id, a).min(v.core.short_balance(&id, a));
                    if n > 0 {
                        v.core.close(a, &id, &n.min(amount));
                    }
                }
            }
            for id in ids {
                let t = v.core.totals(&id);
                assert_eq!(t.long, t.short);
            }
            assert_eq!(v.usdc.balance(&v.core.address), collateral_of(&v, &ids, &v.usdc));
            assert_eq!(v.xlm.balance(&v.core.address), collateral_of(&v, &ids, &v.xlm));
        }

        v.warp(EXPIRY);
        v.set_price("XLM", (rng.next(40) as i128 + 5) * ONE / 100);
        v.set_price("BTC", (rng.next(30_000) as i128 + 85_000) * ONE);
        for id in ids {
            v.core.settle_series(&id);
            for u in &users {
                if v.core.long_balance(&id, u) > 0 {
                    v.core.redeem(u, &id);
                }
                if v.core.short_balance(&id, u) > 0 {
                    v.core.settle_short(u, &id);
                }
            }
            assert_eq!(v.core.totals(&id).long, 0);
            assert_eq!(v.core.totals(&id).short, 0);
        }
        // Rounding dust only (a few stroops per participant per series).
        assert!(v.usdc.balance(&v.core.address) < 100);
        assert!(v.xlm.balance(&v.core.address) < 100);
        assert_eq!(v.usdc.balance(&v.core.address), collateral_of(&v, &ids, &v.usdc));
    }
}
