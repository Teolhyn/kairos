//! Pure matching rules: no storage, no tokens. Unit-tested in isolation.
use kairos_shared::types::Side;
use soroban_sdk::Vec;

use crate::types::BookEntry;

/// Price grid: 0.0001 USDC.
pub const TICK: i128 = 1_000;

pub fn valid_price(price: i128) -> bool {
    price > 0 && price % TICK == 0
}

/// Whether an incoming order on `taker_side` with limit `limit` trades
/// against a resting order at `resting`.
pub fn crosses(taker_side: Side, limit: i128, resting: i128) -> bool {
    match taker_side {
        Side::Buy => resting <= limit,
        Side::Sell => resting >= limit,
    }
}

/// Whether `a` has strictly better priority than `b` on `side`.
fn better(side: Side, a: i128, b: i128) -> bool {
    match side {
        Side::Buy => a > b,
        Side::Sell => a < b,
    }
}

/// Index at which a new order at `price` joins `side`: after every order at
/// the same or a better price (price-time priority).
pub fn insert_index(entries: &Vec<BookEntry>, side: Side, price: i128) -> u32 {
    let mut i = 0;
    for e in entries.iter() {
        if better(side, price, e.price) {
            return i;
        }
        i += 1;
    }
    i
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{vec, Env};

    fn entries(env: &Env, prices: &[i128]) -> Vec<BookEntry> {
        let mut v = vec![env];
        for (i, p) in prices.iter().enumerate() {
            v.push_back(BookEntry { price: *p, id: i as u64 + 1, size: 1 });
        }
        v
    }

    #[test]
    fn crossing_rules() {
        assert!(crosses(Side::Buy, 100, 100));
        assert!(crosses(Side::Buy, 100, 90));
        assert!(!crosses(Side::Buy, 100, 101));
        assert!(crosses(Side::Sell, 100, 100));
        assert!(crosses(Side::Sell, 100, 110));
        assert!(!crosses(Side::Sell, 100, 99));
    }

    #[test]
    fn bids_sort_descending_fifo() {
        let env = Env::default();
        let bids = entries(&env, &[300, 200, 200, 100]);
        assert_eq!(insert_index(&bids, Side::Buy, 400), 0);
        assert_eq!(insert_index(&bids, Side::Buy, 200), 3); // behind both 200s
        assert_eq!(insert_index(&bids, Side::Buy, 150), 3);
        assert_eq!(insert_index(&bids, Side::Buy, 50), 4);
    }

    #[test]
    fn asks_sort_ascending_fifo() {
        let env = Env::default();
        let asks = entries(&env, &[100, 200, 200, 300]);
        assert_eq!(insert_index(&asks, Side::Sell, 50), 0);
        assert_eq!(insert_index(&asks, Side::Sell, 200), 3);
        assert_eq!(insert_index(&asks, Side::Sell, 400), 4);
        assert_eq!(insert_index(&Vec::new(&env), Side::Sell, 1), 0);
    }

    #[test]
    fn tick_grid() {
        assert!(valid_price(TICK));
        assert!(valid_price(5 * TICK));
        assert!(!valid_price(TICK + 1));
        assert!(!valid_price(0));
        assert!(!valid_price(-TICK));
    }
}
