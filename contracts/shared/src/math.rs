//! Fixed-point arithmetic and option formulas.
//!
//! Every function returns `None` on overflow or invalid input so callers can
//! map it to their own contract error. Rounding is always explicit and always
//! favours the protocol: what the venue *takes* rounds up, what it *pays* rounds
//! down. That keeps the core solvent to the last stroop.
use crate::types::OptionKind;

/// 7-decimal fixed point (Stellar asset precision).
pub const SCALE: i128 = 10_000_000;
/// Basis-point denominator.
pub const BPS: i128 = 10_000;

/// Rounding direction for a division.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Rounding {
    Down,
    Up,
}

/// `a * b / d` for non-negative inputs, rounded as requested.
pub fn mul_div(a: i128, b: i128, d: i128, rounding: Rounding) -> Option<i128> {
    if a < 0 || b < 0 || d <= 0 {
        return None;
    }
    let p = a.checked_mul(b)?;
    let q = p / d;
    match rounding {
        Rounding::Down => Some(q),
        Rounding::Up if p % d != 0 => q.checked_add(1),
        Rounding::Up => Some(q),
    }
}

/// Fee of `bps` on `amount`, rounded up.
pub fn fee(amount: i128, bps: u32) -> Option<i128> {
    mul_div(amount, bps as i128, BPS, Rounding::Up)
}

/// Premium (USDC) for `amount` options at `price` USDC per option.
pub fn premium(price: i128, amount: i128, rounding: Rounding) -> Option<i128> {
    mul_div(price, amount, SCALE, rounding)
}

/// Rescales an oracle price with `decimals` decimals to 7 decimals (rounded down).
pub fn normalize_price(price: i128, decimals: u32) -> Option<i128> {
    if price <= 0 {
        return None;
    }
    if decimals >= 7 {
        let div = 10i128.checked_pow(decimals - 7)?;
        Some(price / div).filter(|p| *p > 0)
    } else {
        price.checked_mul(10i128.checked_pow(7 - decimals)?)
    }
}

/// Whether the strikes are valid for the kind (positive; `K1 < K2` for spreads).
pub fn valid_strikes(kind: OptionKind, strike: i128, strike2: i128) -> bool {
    if strike <= 0 {
        return false;
    }
    if kind.is_spread() {
        strike2 > strike
    } else {
        strike2 == 0
    }
}

/// Collateral a writer must lock for `amount` options, rounded up.
///
/// Units are those of the series' collateral token: the underlying for calls,
/// USDC for everything else.
pub fn collateral_required(kind: OptionKind, strike: i128, strike2: i128, amount: i128) -> Option<i128> {
    if amount < 0 {
        return None;
    }
    match kind {
        OptionKind::Call => Some(amount),
        OptionKind::Put => mul_div(amount, strike, SCALE, Rounding::Up),
        OptionKind::CallSpread | OptionKind::PutSpread => {
            mul_div(amount, strike2.checked_sub(strike)?, SCALE, Rounding::Up)
        }
    }
}

/// Intrinsic value of `amount` options at settlement price `spot`, in collateral-token units.
///
/// Pass [`Rounding::Down`] for what holders receive and [`Rounding::Up`] for
/// what is deducted from writers, so total payouts never exceed deductions.
pub fn payoff(
    kind: OptionKind,
    strike: i128,
    strike2: i128,
    spot: i128,
    amount: i128,
    rounding: Rounding,
) -> Option<i128> {
    if spot <= 0 || amount < 0 {
        return None;
    }
    let width = strike2 - strike;
    let value = match kind {
        OptionKind::Call => {
            if spot <= strike {
                return Some(0);
            }
            // Paid in the underlying: (S-K)/S units per option.
            return mul_div(amount, spot - strike, spot, rounding);
        }
        OptionKind::Put => (strike - spot).max(0),
        OptionKind::CallSpread => (spot - strike).clamp(0, width),
        OptionKind::PutSpread => (strike2 - spot).clamp(0, width),
    };
    mul_div(amount, value, SCALE, rounding)
}

/// Integer square root (floor) of a non-negative value.
pub fn isqrt(n: i128) -> Option<i128> {
    if n < 0 {
        return None;
    }
    if n < 2 {
        return Some(n);
    }
    // Newton's method from an upper bound: converges downward to floor(sqrt(n)).
    let mut x = n;
    let mut y = (x + 1) / 2;
    while y < x {
        x = y;
        y = (x + n / x) / 2;
    }
    Some(x)
}

/// Seconds in a day, the unit vault auction rates are quoted per.
pub const DAY_SECS: u64 = 86_400;

/// A per-day auction rate in bps scaled to `tte` seconds to expiry, as a
/// 7-decimal fraction of collateral: `bps / BPS * sqrt(tte / 1 day)`,
/// rounded down.
pub fn auction_rate(bps: u32, tte: u64) -> Option<i128> {
    let root = isqrt((tte as i128).checked_mul(SCALE)?.checked_mul(SCALE)? / DAY_SECS as i128)?;
    mul_div(bps as i128, root, BPS, Rounding::Down)
}

/// The auction's rate (7-decimal fraction of collateral) `elapsed` seconds
/// after it started: linear from `start` to `floor` over `duration`, then flat.
pub fn auction_rate_at(start: i128, floor: i128, duration: u64, elapsed: u64) -> Option<i128> {
    if floor > start || duration == 0 {
        return None;
    }
    if elapsed >= duration {
        return Some(floor);
    }
    let left = mul_div(start - floor, (duration - elapsed) as i128, duration as i128, Rounding::Down)?;
    floor.checked_add(left)
}

#[cfg(test)]
mod tests {
    use super::*;
    use OptionKind::*;

    const ONE: i128 = SCALE;

    #[test]
    fn integer_sqrt() {
        assert_eq!(isqrt(0), Some(0));
        assert_eq!(isqrt(1), Some(1));
        assert_eq!(isqrt(15), Some(3));
        assert_eq!(isqrt(16), Some(4));
        assert_eq!(isqrt(SCALE * SCALE * 7), Some(26_457_513));
        assert_eq!(isqrt(-1), None);
    }

    #[test]
    fn auction_rates() {
        // 50 bps/day at one day to expiry is 0.5%; at 7 days, 0.5% * sqrt(7).
        assert_eq!(auction_rate(50, DAY_SECS), Some(50_000));
        assert_eq!(auction_rate(50, 7 * DAY_SECS), Some(132_287));
        assert_eq!(auction_rate_at(1_000, 100, 100, 0), Some(1_000));
        assert_eq!(auction_rate_at(1_000, 100, 100, 50), Some(550));
        assert_eq!(auction_rate_at(1_000, 100, 100, 100), Some(100));
        assert_eq!(auction_rate_at(1_000, 100, 100, 1_000), Some(100));
        assert_eq!(auction_rate_at(100, 1_000, 100, 0), None);
    }

    #[test]
    fn mul_div_rounding() {
        assert_eq!(mul_div(10, 10, 3, Rounding::Down), Some(33));
        assert_eq!(mul_div(10, 10, 3, Rounding::Up), Some(34));
        assert_eq!(mul_div(9, 10, 3, Rounding::Up), Some(30));
        assert_eq!(mul_div(0, 10, 3, Rounding::Up), Some(0));
        assert_eq!(mul_div(-1, 10, 3, Rounding::Down), None);
        assert_eq!(mul_div(1, 1, 0, Rounding::Down), None);
        assert_eq!(mul_div(i128::MAX, 2, 1, Rounding::Down), None);
    }

    #[test]
    fn fees_round_up() {
        assert_eq!(fee(1_000_000, 30), Some(3_000));
        assert_eq!(fee(1, 30), Some(1));
        assert_eq!(fee(0, 30), Some(0));
        assert_eq!(fee(1_000_000, 0), Some(0));
    }

    #[test]
    fn premium_math() {
        // 2.5 options at 0.12 USDC each = 0.3 USDC
        assert_eq!(premium(1_200_000, 25_000_000, Rounding::Down), Some(3_000_000));
    }

    #[test]
    fn normalize_oracle_decimals() {
        assert_eq!(normalize_price(12_345_678_900_000_000, 14), Some(1_234_567_890));
        assert_eq!(normalize_price(123, 2), Some(12_300_000));
        assert_eq!(normalize_price(1_0000000, 7), Some(1_0000000));
        assert_eq!(normalize_price(0, 7), None);
        assert_eq!(normalize_price(1, 14), None); // rounds to zero
    }

    #[test]
    fn strike_validation() {
        assert!(valid_strikes(Call, ONE, 0));
        assert!(!valid_strikes(Call, ONE, 2 * ONE));
        assert!(!valid_strikes(Put, 0, 0));
        assert!(valid_strikes(CallSpread, ONE, 2 * ONE));
        assert!(!valid_strikes(PutSpread, 2 * ONE, ONE));
        assert!(!valid_strikes(PutSpread, ONE, ONE));
    }

    #[test]
    fn collateral_table() {
        let k = 100 * ONE;
        assert_eq!(collateral_required(Call, k, 0, 3 * ONE), Some(3 * ONE));
        assert_eq!(collateral_required(Put, k, 0, 3 * ONE), Some(300 * ONE));
        assert_eq!(collateral_required(CallSpread, k, 110 * ONE, 3 * ONE), Some(30 * ONE));
        assert_eq!(collateral_required(PutSpread, 90 * ONE, k, 3 * ONE), Some(30 * ONE));
        // A fractional result rounds up.
        assert_eq!(collateral_required(Put, 3, 0, 1), Some(1));
    }

    #[test]
    fn payoff_table() {
        let k = 100 * ONE;
        let (k2, lo) = (120 * ONE, 80 * ONE);
        let d = Rounding::Down;
        // Call pays (S-K)/S units of the underlying: S=125, K=100 -> 0.2 per option.
        assert_eq!(payoff(Call, k, 0, 125 * ONE, 10 * ONE, d), Some(2 * ONE));
        assert_eq!(payoff(Call, k, 0, k, 10 * ONE, d), Some(0));
        assert_eq!(payoff(Call, k, 0, 50 * ONE, 10 * ONE, d), Some(0));
        // Put pays K-S USDC.
        assert_eq!(payoff(Put, k, 0, 75 * ONE, 2 * ONE, d), Some(50 * ONE));
        assert_eq!(payoff(Put, k, 0, 130 * ONE, 2 * ONE, d), Some(0));
        // Spreads are clamped to their width.
        assert_eq!(payoff(CallSpread, k, k2, 110 * ONE, ONE, d), Some(10 * ONE));
        assert_eq!(payoff(CallSpread, k, k2, 500 * ONE, ONE, d), Some(20 * ONE));
        assert_eq!(payoff(CallSpread, k, k2, 90 * ONE, ONE, d), Some(0));
        assert_eq!(payoff(PutSpread, lo, k, 85 * ONE, ONE, d), Some(15 * ONE));
        assert_eq!(payoff(PutSpread, lo, k, ONE, ONE, d), Some(20 * ONE));
        assert_eq!(payoff(PutSpread, lo, k, 101 * ONE, ONE, d), Some(0));
    }

    /// Deterministic pseudo-random sweep: the payoff never exceeds collateral,
    /// and the protocol-side (rounded-up) payoff is never less than the holder side.
    #[test]
    fn payoff_never_exceeds_collateral() {
        let mut seed: u64 = 0x9E37_79B9_7F4A_7C15;
        let mut next = |m: u64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed % m) as i128 + 1
        };
        for _ in 0..20_000 {
            let k1 = next(1_000_000) * 1_000;
            let k2 = k1 + next(1_000_000) * 1_000;
            let spot = next(4_000_000) * 1_000;
            let amount = next(1_000_000_000_000);
            for kind in [Call, Put, CallSpread, PutSpread] {
                let k2 = if kind.is_spread() { k2 } else { 0 };
                let c = collateral_required(kind, k1, k2, amount).unwrap();
                let hold = payoff(kind, k1, k2, spot, amount, Rounding::Down).unwrap();
                let owe = payoff(kind, k1, k2, spot, amount, Rounding::Up).unwrap();
                assert!(hold <= owe, "{kind:?}");
                assert!(owe <= c, "{kind:?} k1={k1} k2={k2} s={spot} a={amount}");
            }
        }
    }
}
