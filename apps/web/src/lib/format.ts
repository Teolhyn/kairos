/** Display helpers. Accounting stays in bigint; these are for eyes only. */
export const nf = (n: number, digits = 2) =>
  Number.isFinite(n) ? n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }) : "—";

/** Sensible precision for a USD price of any magnitude. */
export function px(n: number): string {
  if (!n) return "—";
  const a = Math.abs(n);
  const d = a >= 1000 ? 0 : a >= 10 ? 2 : a >= 1 ? 3 : a >= 0.01 ? 4 : 5;
  return nf(n, d);
}

export const pct = (n: number, digits = 1) => (Number.isFinite(n) ? `${(n * 100).toFixed(digits)}%` : "—");

export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export function expiryLabel(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.getUTCDate()} ${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} ${String(d.getUTCHours()).padStart(2, "0")}:00Z`;
}

export function countdown(ts: number, now = Date.now() / 1000): string {
  let s = Math.max(0, Math.floor(ts - now));
  const d = Math.floor(s / 86_400);
  s -= d * 86_400;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s - h * 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}

/** Strike display: no trailing zeros, thousands separators. */
export const strike = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 4 });
