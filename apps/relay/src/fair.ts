/** Model fair value of a series: pure, shared by the relay and the standalone maker bot. */
import { priceSeries, smileVol, toNumber, type Series } from "@kairos/sdk";

export function fairValue(s: Series, spot: number, now = Date.now() / 1000) {
  const strike = toNumber(s.strike);
  const strike2 = toNumber(s.strike2);
  const g = priceSeries(s.kind, s.underlying, spot, strike, strike2, s.expiry - now);
  return { ...g, iv: smileVol(s.underlying, spot, strike) };
}
