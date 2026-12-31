/** Model fair value of a series: pure, shared by the relay and the standalone maker bot. */
import { makeMarket, priceSeries, smileVol, toNumber, type Series } from "@kairos/sdk";

export function fairValue(s: Series, spot: number, now = Date.now() / 1000) {
  const strike = toNumber(s.strike);
  const strike2 = toNumber(s.strike2);
  const g = priceSeries(s.kind, s.underlying, spot, strike, strike2, s.expiry - now);
  return { ...g, iv: smileVol(s.underlying, spot, strike) };
}

const RFQ_SPREAD_BPS = 400;
/**
 * RFQ settles one total premium, so its price per option is not bound to the
 * order book's 0.0001 tick. On that tick a spread worth 0.00017 would cost
 * 0.0003; on the smallest token unit it costs fair value plus 2%.
 */
const RFQ_TICK = 1e-7;

/** The maker's RFQ price per option around fair value. */
export const rfqMarket = (fair: number) => makeMarket(fair, RFQ_SPREAD_BPS, RFQ_TICK);
