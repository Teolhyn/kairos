/** Stellar assets and every Kairos amount use 7 decimals. */
export const DECIMALS = 7;
export const SCALE = 10_000_000n;
export const BPS = 10_000n;

/** Parses a decimal string or number into 7-decimal base units (truncating extra digits). */
export function toUnits(value: string | number, decimals = DECIMALS): bigint {
  const s = typeof value === "number" ? value.toFixed(decimals) : value.trim();
  if (!/^-?\d*(\.\d*)?$/.test(s) || s === "" || s === "." || s === "-") throw new Error(`invalid amount: ${value}`);
  const neg = s.startsWith("-");
  const [int = "0", frac = ""] = (neg ? s.slice(1) : s).split(".");
  const units = BigInt(int || "0") * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
  return neg ? -units : units;
}

/** Formats base units as a decimal string with at most `maxFraction` digits (trailing zeros trimmed). */
export function fromUnits(units: bigint, maxFraction = DECIMALS, decimals = DECIMALS): string {
  const neg = units < 0n;
  const abs = neg ? -units : units;
  const base = 10n ** BigInt(decimals);
  const int = abs / base;
  let frac = (abs % base).toString().padStart(decimals, "0").slice(0, maxFraction).replace(/0+$/, "");
  const out = frac ? `${int}.${frac}` : `${int}`;
  return neg && out !== "0" ? `-${out}` : out;
}

/** Base units to a JS number (for charts and pricing only, never for accounting). */
export function toNumber(units: bigint, decimals = DECIMALS): number {
  return Number(units) / 10 ** decimals;
}

/** Thousands-separated display with a fixed number of fraction digits. */
export function formatAmount(units: bigint, fraction = 2): string {
  const n = toNumber(units);
  return n.toLocaleString("en-US", { minimumFractionDigits: fraction, maximumFractionDigits: fraction });
}
