/**
 * Contract error codes → human messages. Codes are stable across releases.
 * An error string looks like `Error(Contract, #13)`; the same number means
 * different things in different contracts, so pass the contract you called.
 */
import { Errors as CoreErrors } from "./bindings/core.js";
import { Errors as BookErrors } from "./bindings/orderbook.js";
import { Errors as RfqErrors } from "./bindings/rfq.js";
import { Errors as VaultErrors } from "./bindings/vault.js";

export type ContractName = "core" | "orderbook" | "rfq" | "vault";

const TABLES: Record<ContractName, Record<number, { message: string }>> = {
  core: CoreErrors,
  orderbook: BookErrors,
  rfq: RfqErrors,
  vault: VaultErrors,
};

/** Splits `CamelCase` into words. */
const words = (s: string) => s.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();

export class KairosError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly contract?: ContractName,
    readonly cause?: unknown,
  ) {
    super(message);
  }
}

/** Best-effort decoding of a simulation / submission failure. */
export function parseError(err: unknown, contract?: ContractName): KairosError {
  if (err instanceof KairosError) return err;
  const raw = err instanceof Error ? err.message : String(err);
  const m = raw.match(/Error\(Contract, #(\d+)\)/);
  if (m) {
    const code = Number(m[1]);
    const order: ContractName[] = contract ? [contract, "core"] : ["core", "orderbook", "rfq", "vault"];
    for (const c of order) {
      const e = TABLES[c][code];
      if (e) return new KairosError(words(e.message), code, c, err);
    }
    return new KairosError(`contract error #${code}`, code, contract, err);
  }
  if (/insufficient|balance|underflow/i.test(raw) && /Error\(Contract, #10\)|token/i.test(raw)) {
    return new KairosError("insufficient token balance", undefined, undefined, err);
  }
  if (/trustline/i.test(raw)) return new KairosError("missing trustline for this asset", undefined, undefined, err);
  if (/Auth, InvalidAction/.test(raw)) return new KairosError("authorization failed", undefined, undefined, err);
  return new KairosError(raw.split("\n")[0].slice(0, 240), undefined, undefined, err);
}
