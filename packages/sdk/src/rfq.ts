/**
 * RFQ wire format and the two halves of a fill.
 *
 * 1. Taker → relay: `QuoteRequest`. Relay → taker: `QuoteJson` (firm, short-lived).
 * 2. Taker simulates `rfq.execute(quote, taker)` and sends `tx.toJSON()` to the relay.
 * 3. The maker checks the transaction carries exactly its quote, signs its
 *    authorization entry, and returns the JSON.
 * 4. The taker signs the envelope and submits.
 */
import { Address, xdr } from "@stellar/stellar-sdk";
import type { Leg, Quote } from "./bindings/rfq.js";
import type { KairosClient } from "./client.js";
import type { Signer } from "./signer.js";

export type TakerSide = "buy" | "sell";

export interface QuoteRequest {
  taker: string;
  legs: { seriesId: number; amount: string; side: TakerSide }[];
  /** Premium token contract; defaults to USDC. */
  premiumToken?: string;
}

/** A quote with bigints as decimal strings, safe to send as JSON. */
export interface QuoteJson {
  id: string;
  maker: string;
  taker?: string;
  legs: { series_id: number; amount: string; taker_buys: boolean; open: boolean }[];
  premium_token: string;
  /** Net premium the taker pays (negative: the taker receives). */
  premium: string;
  valid_until: number;
}

export interface QuoteResponse {
  quote: QuoteJson;
  /** Fair value per leg (USD per option), for display. */
  fair: number[];
  /** Protocol taker fee the fill will charge, in premium-token units. */
  fee: string;
}

export function quoteFromJson(q: QuoteJson): Quote {
  return {
    id: BigInt(q.id),
    maker: q.maker,
    taker: q.taker,
    legs: q.legs.map(
      (l): Leg => ({ series_id: l.series_id, amount: BigInt(l.amount), taker_buys: l.taker_buys, open: l.open }),
    ),
    premium_token: q.premium_token,
    premium: BigInt(q.premium),
    valid_until: BigInt(q.valid_until),
  };
}

export function quoteToJson(q: Quote): QuoteJson {
  return {
    id: q.id.toString(),
    maker: q.maker,
    taker: q.taker ?? undefined,
    legs: q.legs.map((l) => ({
      series_id: Number(l.series_id),
      amount: l.amount.toString(),
      taker_buys: l.taker_buys,
      open: l.open,
    })),
    premium_token: q.premium_token,
    premium: q.premium.toString(),
    valid_until: Number(q.valid_until),
  };
}

/** Taker half: simulate the fill; returns the JSON to send to the maker. */
export async function prepareFill(client: KairosClient, quote: QuoteJson): Promise<string> {
  if (!client.signer) throw new Error("connect a wallet first");
  const tx = await client.rfq.execute({ quote: quoteFromJson(quote), taker: client.signer.address });
  return tx.toJSON();
}

/** Taker half: submit the maker-signed transaction. Returns the fee paid. */
export async function submitFill(client: KairosClient, signedJson: string): Promise<bigint> {
  const tx = client.rfq.txFromJSON<bigint>(signedJson);
  const sent = await tx.signAndSend();
  return BigInt(sent.result as bigint);
}

/**
 * Maker half: verifies `json` executes exactly `quote` and signs the maker's
 * authorization entry, valid for `ledgers` ledgers.
 */
export async function makerSign(client: KairosClient, maker: Signer, json: string, quote: QuoteJson, ledgers = 24) {
  const tx = client.withSigner(maker).rfq.txFromJSON<bigint>(json);
  const func = (tx.built?.operations[0] as { func?: xdr.HostFunction } | undefined)?.func;
  if (!func || func.type !== "hostFunctionTypeInvokeContract" || func.invokeContract.functionName.toString() !== "execute") {
    throw new Error("not an rfq.execute transaction");
  }
  const taker = Address.fromScVal(func.invokeContract.args[1]).toString();
  const expected = client.rfq.spec.funcArgsToScVals("execute", { quote: quoteFromJson(quote), taker });
  if (!func.invokeContract.args[0].equals(expected[0])) throw new Error("transaction does not match the quote");
  const latest = await client.server.getLatestLedger();
  await tx.signAuthEntries({
    address: maker.address,
    signAuthEntry: maker.signAuthEntry,
    expiration: latest.sequence + ledgers,
  });
  return tx.toJSON();
}
