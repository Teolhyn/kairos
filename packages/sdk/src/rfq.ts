/**
 * RFQ wire format and the two halves of a fill.
 *
 * 1. Taker → relay: `QuoteRequest`. Relay → taker: `QuoteJson` (firm, short-lived).
 * 2. Taker simulates `rfq.execute(quote, taker)` and sends `tx.toJSON()` to the relay.
 * 3. The maker checks the transaction carries exactly its quote and asks it to
 *    authorize nothing else, signs its authorization entry, and returns the JSON.
 * 4. The taker takes only the maker's signed entry from that JSON, puts it in
 *    its own transaction, re-simulates, signs and submits.
 */
import {
  Account,
  Address,
  BASE_FEE,
  Operation,
  TransactionBuilder,
  inspectAuthEntry,
  rpc,
  type Transaction,
  type xdr,
} from "@stellar/stellar-sdk";
import type { Leg, Quote } from "./bindings/rfq.js";
import { READ_SOURCE, type KairosClient } from "./client.js";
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

/** Taker half: simulate the fill; returns the JSON to send to the maker. Keep it for `submitFill`. */
export async function prepareFill(client: KairosClient, quote: QuoteJson): Promise<string> {
  if (!client.signer) throw new Error("connect a wallet first");
  const tx = await client.rfq.execute({ quote: quoteFromJson(quote), taker: client.signer.address });
  return tx.toJSON();
}

/**
 * Taker half: submits the fill. Returns the fee paid.
 *
 * The relay's response is not trusted as a transaction. Only the maker's
 * signed authorization entries are taken from it, each of which must
 * authorize exactly the invocation the taker's own `preparedJson` holds;
 * they are spliced into the taker's transaction, which is re-simulated (the
 * signature check costs resources the first simulation did not count) and
 * then signed and sent.
 */
export async function submitFill(
  client: KairosClient,
  preparedJson: string,
  signedJson: string,
  quote: QuoteJson,
): Promise<bigint> {
  const tx = client.rfq.txFromJSON<bigint>(preparedJson);
  const signed = client.rfq.txFromJSON<bigint>(signedJson);
  const mine = invokeOp(tx.built);
  const theirs = invokeOp(signed.built);
  if (theirs.func.toXdr("base64") !== mine.func.toXdr("base64")) throw new Error("maker signed a different call");

  const signedByMaker = theirs.auth.filter((e) => inspectAuthEntry(e).address === quote.maker);
  const auth = mine.auth.map((entry) => {
    if (inspectAuthEntry(entry).address !== quote.maker) return entry;
    const want = invocationXdr(entry);
    const i = signedByMaker.findIndex((e) => invocationXdr(e) === want && inspectAuthEntry(e).signed);
    if (i < 0) throw new Error("maker did not sign the expected authorization");
    return signedByMaker.splice(i, 1)[0];
  });
  tx.built = TransactionBuilder.cloneFrom(tx.built!)
    .clearOperations()
    .addOperation(Operation.invokeHostFunction({ func: mine.func, auth }))
    .build();
  return BigInt(await client.submit(tx, { resimulate: true }));
}

/**
 * Maker half: verifies `json` executes exactly `quote` and signs the maker's
 * authorization entry, valid for `ledgers` ledgers.
 *
 * The taker builds the transaction, including the maker's unsigned entries,
 * and a signed entry authorizes whatever invocation it names. So the maker
 * simulates the call itself and refuses unless every entry for its address
 * authorizes exactly an invocation that simulation produced.
 */
export async function makerSign(client: KairosClient, maker: Signer, json: string, quote: QuoteJson, ledgers = 24) {
  // txFromJSON already rejects any contract other than the RFQ and any method other than `execute`.
  const tx = client.withSigner(maker).rfq.txFromJSON<bigint>(json);
  const { func, auth } = invokeOp(tx.built);
  if (func.type !== "hostFunctionTypeInvokeContract" || func.invokeContract.args.length !== 2) {
    throw new Error("not an rfq.execute transaction");
  }
  const taker = Address.fromScVal(func.invokeContract.args[1]).toString();
  if (quote.taker && quote.taker !== taker) throw new Error("quote is reserved for another taker");
  const expected = client.rfq.spec.funcArgsToScVals("execute", { quote: quoteFromJson(quote), taker });
  if (!func.invokeContract.args[0].equals(expected[0])) throw new Error("transaction does not match the quote");

  // Simulate the same call to learn what the maker must authorize. The source
  // is not the taker, who may be a contract account and cannot be one.
  const draft = new TransactionBuilder(new Account(READ_SOURCE, "0"), {
    fee: BASE_FEE,
    networkPassphrase: client.deployment.networkPassphrase,
  })
    .addOperation(Operation.invokeHostFunction({ func, auth: [] }))
    .setTimeout(30)
    .build();
  const sim = await client.server.simulateTransaction(draft);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`fill would fail: ${sim.error}`);
  const allowed = (sim.result?.auth ?? []).filter((e) => inspectAuthEntry(e).address === maker.address).map(invocationXdr);
  const requested = auth.filter((e) => inspectAuthEntry(e).address === maker.address).map(invocationXdr);
  if (requested.length !== allowed.length || requested.some((x) => !allowed.includes(x))) {
    throw new Error("transaction asks the maker to authorize something other than the quote");
  }

  const latest = await client.server.getLatestLedger();
  await tx.signAuthEntries({
    address: maker.address,
    signAuthEntry: maker.signAuthEntry,
    expiration: latest.sequence + ledgers,
  });
  return tx.toJSON();
}

function invokeOp(built: Transaction | undefined): { func: xdr.HostFunction; auth: xdr.SorobanAuthorizationEntry[] } {
  const op = built?.operations[0] as Operation.InvokeHostFunction | undefined;
  if (!op || built!.operations.length !== 1 || op.type !== "invokeHostFunction") throw new Error("not a contract call");
  return { func: op.func, auth: op.auth ?? [] };
}

const invocationXdr = (e: xdr.SorobanAuthorizationEntry) => inspectAuthEntry(e).invocation.toXdr("base64");
