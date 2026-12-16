//! Fixed-point Black-Scholes and realized volatility, so a vault can value
//! the option it auctions on-chain.
//!
//! Dimensionless quantities use 18 decimals ([`WAD`]). Option values are
//! returned per unit of collateral (per underlying for a call, per strike
//! dollar for a put), which keeps them precise without multiplying large
//! prices together. The formulas match `packages/sdk/src/pricing.ts`
//! (Abramowitz–Stegun normal CDF, r = 0, the same volatility smile).
use crate::math::{isqrt, BPS};

/// 18-decimal fixed point.
pub const WAD: i128 = 1_000_000_000_000_000_000;
/// Seconds in the 365-day year volatility is quoted over.
pub const YEAR_SECS: i128 = 365 * 86_400;
const LN2: i128 = 693_147_180_559_945_309;

fn mul(a: i128, b: i128) -> Option<i128> {
    Some(a.checked_mul(b)? / WAD)
}

fn div(a: i128, b: i128) -> Option<i128> {
    if b == 0 {
        return None;
    }
    Some(a.checked_mul(WAD)? / b)
}

/// Square root of a non-negative WAD value.
pub fn sqrt_wad(x: i128) -> Option<i128> {
    isqrt(x.checked_mul(WAD)?)
}

/// Natural log of a positive WAD value.
pub fn ln_wad(x: i128) -> Option<i128> {
    if x <= 0 {
        return None;
    }
    // x = y * 2^k with y in [1, 2).
    let (mut y, mut k) = (x, 0i128);
    while y >= 2 * WAD {
        y >>= 1;
        k += 1;
    }
    while y < WAD {
        y <<= 1;
        k -= 1;
    }
    // ln(y) = 2 atanh(z), z = (y - 1) / (y + 1) <= 1/3.
    let z = div(y - WAD, y + WAD)?;
    let z2 = mul(z, z)?;
    let (mut term, mut sum, mut n) = (z, 0i128, 1i128);
    while term != 0 {
        sum += term / n;
        term = mul(term, z2)?;
        n += 2;
    }
    Some(k * LN2 + 2 * sum)
}

/// `e^x` for a WAD value; `None` above 40 (no caller needs more).
pub fn exp_wad(x: i128) -> Option<i128> {
    if x < -42 * WAD {
        return Some(0);
    }
    if x > 40 * WAD {
        return None;
    }
    // x = k ln2 + r with |r| <= ln2 / 2.
    let k = if x >= 0 { (x + LN2 / 2) / LN2 } else { (x - LN2 / 2) / LN2 };
    let r = x - k * LN2;
    let (mut term, mut sum, mut n) = (WAD, WAD, 1i128);
    loop {
        term = mul(term, r)? / n;
        if term == 0 {
            break;
        }
        sum += term;
        n += 1;
    }
    Some(if k >= 0 { sum << k } else { sum >> -k })
}

/// Standard normal CDF of a WAD value (Abramowitz–Stegun, |error| < 7.5e-8).
pub fn norm_cdf_wad(x: i128) -> Option<i128> {
    let ax = x.abs();
    if ax > 10 * WAD {
        return Some(if x > 0 { WAD } else { 0 });
    }
    let t = div(WAD, WAD + mul(231_641_900_000_000_000, ax)?)?;
    let d = mul(398_942_280_401_432_700, exp_wad(-mul(x, x)? / 2)?)?;
    let mut poly = 1_330_274_429_000_000_000;
    for c in [-1_821_255_978_000_000_000, 1_781_477_937_000_000_000, -356_563_782_000_000_000, 319_381_530_000_000_000]
    {
        poly = c + mul(t, poly)?;
    }
    let p = mul(d, mul(t, poly)?)?;
    Some(if x >= 0 { WAD - p } else { p })
}

/// The demo maker's smile applied to a base volatility (bps): it rises with
/// `|ln(K/S)|`, and strikes below spot get a little more (skew).
pub fn smile_vol_bps(vol_bps: u32, spot: i128, strike: i128) -> Option<u32> {
    let m = ln_wad(div(strike, spot)?)?;
    let skew = if m < 0 { -m / 4 } else { 0 };
    let factor = WAD + mul(900_000_000_000_000_000, m.abs())? + skew;
    u32::try_from(mul(vol_bps as i128, factor)?).ok()
}

/// Black-Scholes value (r = 0) as a WAD fraction of the collateral behind
/// one option: of one underlying for a call, of the strike for a put.
/// `spot` and `strike` share any fixed-point scale.
pub fn option_rate(call: bool, spot: i128, strike: i128, tte_secs: u64, vol_bps: u32) -> Option<i128> {
    if spot <= 0 || strike <= 0 {
        return None;
    }
    let sk = div(spot, strike)?; // S/K
    let ks = div(strike, spot)?; // K/S
    let intrinsic = if call { (WAD - ks).max(0) } else { (WAD - sk).max(0) };
    let t = (tte_secs as i128).checked_mul(WAD)? / YEAR_SECS;
    let sigma = (vol_bps as i128).checked_mul(WAD)? / BPS;
    let sq = mul(sigma, sqrt_wad(t)?)?;
    if sq == 0 {
        return Some(intrinsic);
    }
    let d1 = div(ln_wad(sk)? + mul(sq, sq)? / 2, sq)?;
    let d2 = d1 - sq;
    let v = if call {
        // C / S = N(d1) - (K/S) N(d2)
        norm_cdf_wad(d1)? - mul(ks, norm_cdf_wad(d2)?)?
    } else {
        // P / K = N(-d2) - (S/K) N(-d1)
        norm_cdf_wad(-d2)? - mul(sk, norm_cdf_wad(-d1)?)?
    };
    Some(v.max(0))
}

/// Annualized realized volatility (bps) of a price series, with the number
/// of returns it used. Records may come in either time order; gaps are
/// fine because each squared log return is weighted by its actual interval:
/// `var = sum(r^2) / sum(dt) * year`. `None` with fewer than two prices.
pub fn realized_vol_bps(prices: impl Iterator<Item = (u64, i128)>) -> Option<(u32, u32)> {
    let (mut prev, mut sum_r2, mut sum_dt, mut n) = (None::<(u64, i128)>, 0i128, 0i128, 0u32);
    for (ts, p) in prices {
        if p <= 0 {
            continue;
        }
        if let Some((pts, pp)) = prev {
            let dt = ts.abs_diff(pts) as i128;
            if dt > 0 {
                let r = ln_wad(div(p, pp)?)?;
                sum_r2 += mul(r, r)?;
                sum_dt += dt;
                n += 1;
            }
        }
        prev = Some((ts, p));
    }
    if n == 0 {
        return None;
    }
    let var = sum_r2.checked_mul(YEAR_SECS)? / sum_dt;
    let vol = sqrt_wad(var)?;
    Some((u32::try_from(vol.checked_mul(BPS)? / WAD).ok()?, n))
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;

    fn close(a: i128, b: f64, tol: f64) -> bool {
        ((a as f64 / WAD as f64) - b).abs() <= tol
    }

    fn norm_cdf(x: f64) -> f64 {
        let t = 1.0 / (1.0 + 0.2316419 * x.abs());
        let d = 0.3989422804014327 * (-x * x / 2.0).exp();
        let p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
        if x >= 0.0 {
            1.0 - p
        } else {
            p
        }
    }

    /// Float reference, the same formula as the SDK.
    fn reference(call: bool, s: f64, k: f64, tte: f64, vol: f64) -> f64 {
        let t = tte / YEAR_SECS as f64;
        let sq = vol * t.sqrt();
        let d1 = ((s / k).ln() + 0.5 * sq * sq) / sq;
        let d2 = d1 - sq;
        if call {
            norm_cdf(d1) - k / s * norm_cdf(d2)
        } else {
            norm_cdf(-d2) - s / k * norm_cdf(-d1)
        }
    }

    #[test]
    fn logs_and_exps() {
        assert_eq!(ln_wad(WAD), Some(0));
        assert!(close(ln_wad(2 * WAD).unwrap(), core::f64::consts::LN_2, 1e-15));
        assert!(close(ln_wad(WAD / 10).unwrap(), (0.1f64).ln(), 1e-15));
        assert!(close(ln_wad(123_456 * WAD).unwrap(), (123_456f64).ln(), 1e-13));
        assert_eq!(ln_wad(0), None);
        assert_eq!(exp_wad(0), Some(WAD));
        assert!(close(exp_wad(WAD).unwrap(), core::f64::consts::E, 1e-15));
        assert!(close(exp_wad(-5 * WAD / 2).unwrap(), (-2.5f64).exp(), 1e-15));
        assert!(close(exp_wad(20 * WAD).unwrap(), (20f64).exp(), 1e-3));
        for x in [-3 * WAD, -WAD / 3, WAD / 7, 4 * WAD] {
            let back = ln_wad(exp_wad(x).unwrap()).unwrap();
            assert!((back - x).abs() < 1_000, "{x}");
        }
    }

    #[test]
    fn normal_cdf() {
        assert!(close(norm_cdf_wad(0).unwrap(), 0.5, 1e-9));
        for x in [-3.0, -1.2, -0.3, 0.4, 1.0, 2.5] {
            assert!(close(norm_cdf_wad((x * 1e18) as i128).unwrap(), norm_cdf(x), 1e-12), "{x}");
        }
        assert_eq!(norm_cdf_wad(11 * WAD), Some(WAD));
        assert_eq!(norm_cdf_wad(-11 * WAD), Some(0));
    }

    #[test]
    fn option_values_match_the_float_model() {
        let day = 86_400.0;
        for call in [true, false] {
            for otm in [0.0, 0.03, 0.10, 0.25] {
                for tte in [3_600.0, day, 7.0 * day] {
                    for vol in [0.2, 0.8, 2.0] {
                        let s: f64 = 0.25;
                        let k = if call { s * (1.0 + otm) } else { s * (1.0 - otm) };
                        let (si, ki) = ((s * 1e7) as i128, (k * 1e7).round() as i128);
                        let got = option_rate(call, si, ki, tte as u64, (vol * 1e4) as u32).unwrap();
                        let want = reference(call, si as f64, ki as f64, tte, vol);
                        assert!(close(got, want, 1e-9), "call={call} otm={otm} tte={tte} vol={vol}: {got} vs {want}");
                    }
                }
            }
        }
    }

    #[test]
    fn values_order_by_moneyness_and_time() {
        let s = 2_500_000;
        let near = option_rate(true, s, 2_575_000, 86_400, 8_000).unwrap();
        let far = option_rate(true, s, 2_875_000, 86_400, 8_000).unwrap();
        let longer = option_rate(true, s, 2_575_000, 7 * 86_400, 8_000).unwrap();
        assert!(near > 3 * far && longer > near);
        // No time or no vol: intrinsic only.
        assert_eq!(option_rate(true, s, 2_575_000, 0, 8_000), Some(0));
        assert!((option_rate(false, s, 3_000_000, 86_400, 0).unwrap() - WAD / 6).abs() <= 1);
    }

    #[test]
    fn smile() {
        assert_eq!(smile_vol_bps(8_000, 100, 100), Some(8_000));
        // 10% above spot: 1 + 0.9 * ln(1.1).
        assert_eq!(smile_vol_bps(10_000, 100, 110), Some(10_857));
        // 10% below spot: 1 + 0.9 * |ln 0.9| + 0.25 * |ln 0.9|.
        assert_eq!(smile_vol_bps(10_000, 100, 90), Some(11_211));
    }

    #[test]
    fn realized_volatility() {
        // Alternating +/-1% moves every 5 minutes: per-return variance
        // ln(1.01)^2 (and its inverse), so vol = |ln 1.01| * sqrt(year / 300).
        let mut p = 1_000_000_000i128;
        let mut series = [(0u64, 0i128); 21];
        for (i, slot) in series.iter_mut().enumerate() {
            *slot = (10_000 - 300 * i as u64, p);
            p = if i % 2 == 0 { p * 101 / 100 } else { p * 100 / 101 };
        }
        let (vol, n) = realized_vol_bps(series.iter().copied()).unwrap();
        let want = (1.01f64).ln() * (YEAR_SECS as f64 / 300.0).sqrt() * 1e4;
        assert_eq!(n, 20);
        assert!((vol as f64 - want).abs() <= 1.0, "{vol} vs {want}");
        // A gap counts once, over its whole interval.
        let gapped = [(0, 100i128), (600, 101), (900, 100)];
        let (v, n) = realized_vol_bps(gapped.iter().copied()).unwrap();
        assert_eq!(n, 2);
        let want = (((1.01f64).ln().powi(2) * 2.0) / 900.0 * YEAR_SECS as f64).sqrt() * 1e4;
        assert!((v as f64 - want).abs() <= 1.0);
        assert_eq!(realized_vol_bps([(0, 100i128)].into_iter()), None);
        // Flat prices: zero vol.
        assert_eq!(realized_vol_bps([(0, 5i128), (300, 5)].into_iter()), Some((0, 1)));
    }
}
