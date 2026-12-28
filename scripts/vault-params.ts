const ONE = 10_000_000n;

/**
 * Round rules for testnet. The vault values its option on-chain
 * (Black-Scholes on volatility it measures from the oracle's last 20 records,
 * times 1.1, clamped to 30–200%) and auctions it from 1.3× that value down to
 * 0.6× over an hour.
 */
export const VAULT_PARAMS = {
  min_otm_bps: 300,
  max_otm_bps: 1_500,
  min_expiry_secs: 3_600,
  max_expiry_secs: 8 * 86_400,
  start_mult_bps: 13_000,
  floor_mult_bps: 6_000,
  vol_mult_bps: 11_000,
  min_vol_bps: 3_000,
  max_vol_bps: 20_000,
  vol_records: 20,
  min_vol_samples: 10,
  auction_secs: 3_600,
  max_spot_move_bps: 150,
  min_fill_bps: 100,
  deposit_cap: (100_000_000n * ONE).toString(),
};
