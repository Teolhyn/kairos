/**
 * `KairosClient`: one object for every read and write a UI or bot needs.
 * Wraps the generated bindings, converts to bigint-friendly types and
 * decodes contract errors.
 */
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import type { AssembledTransaction } from "@stellar/stellar-sdk/contract";
import * as core from "./bindings/core.js";
import * as book from "./bindings/orderbook.js";
import * as rfqB from "./bindings/rfq.js";
import * as vaultB from "./bindings/vault.js";
import type { Deployment } from "./config.js";
import { KairosError, parseError, type ContractName } from "./errors.js";
import { isSmartSigner, type AnySigner, type SmartSigner } from "./signer.js";
import { toSeries, type Series } from "./types.js";

/** Vault error: the option is worth too little to sell. */
const VAULT_VALUE_TOO_LOW = 23;

export { Side, TimeInForce } from "./bindings/orderbook.js";
export type { Order, Level, Top, PlaceResult, SeriesStats, VenueStats } from "./bindings/orderbook.js";
export type { Position, SeriesTotals, Settlement, FeeConfig } from "./bindings/core.js";
export type { VaultInfo, UserPosition, EpochResult, Round, Auction } from "./bindings/vault.js";
export type { Quote, Leg } from "./bindings/rfq.js";

/** Read-only calls simulate from this well-known funded-or-not account. */
export const READ_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

/** The network asks more for a transaction than `KairosClient.maxFee` allows. Nothing was sent. */
export class FeeTooHighError extends Error {
  constructor(
    readonly fee: number,
    readonly maxFee: number,
  ) {
    super(`fee of ${fee.toFixed(2)} XLM is above the ${maxFee} XLM limit; not sent`);
  }
}

export class KairosClient {
  readonly server: rpc.Server;
  readonly core: core.Client;
  readonly book: book.Client;
  readonly rfq: rfqB.Client;
  private readonly vaults = new Map<string, vaultB.Client>();

  constructor(
    readonly deployment: Deployment,
    readonly signer?: AnySigner,
  ) {
    const allowHttp = deployment.rpcUrl.startsWith("http://");
    this.server = new rpc.Server(deployment.rpcUrl, { allowHttp });
    const c = deployment.contracts;
    this.core = new core.Client(this.opts(c.core));
    this.book = new book.Client(this.opts(c.orderbook));
    this.rfq = new rfqB.Client(this.opts(c.rfq));
  }

  /** Binding client options; writes need a signer. */
  opts(contractId: string) {
    const d = this.deployment;
    const base = { contractId, networkPassphrase: d.networkPassphrase, rpcUrl: d.rpcUrl, allowHttp: d.rpcUrl.startsWith("http://") };
    const s = this.signer;
    if (!s) return base;
    // A smart wallet cannot be a source: simulate from the sponsor, which sends the transaction.
    if (isSmartSigner(s)) return { ...base, publicKey: d.accounts.sponsor };
    return { ...base, publicKey: s.address, signTransaction: s.signTransaction, signAuthEntry: s.signAuthEntry };
  }

  /**
   * Most XLM one transaction may cost; dearer ones are not sent. Unset means no
   * limit. Bots need one: network prices can rise several hundredfold for hours.
   */
  maxFee?: number;

  /** Same client, signing as someone else. */
  withSigner(signer: AnySigner): KairosClient {
    return new KairosClient(this.deployment, signer);
  }

  vault(id: string): vaultB.Client {
    let v = this.vaults.get(id);
    if (!v) {
      v = new vaultB.Client(this.opts(id));
      this.vaults.set(id, v);
    }
    return v;
  }

  // ---- plumbing --------------------------------------------------------------

  /** Simulates a read; decodes contract errors. */
  async read<T>(p: Promise<AssembledTransaction<T>>, contract: ContractName): Promise<T> {
    try {
      const tx = await p;
      return unwrap(tx.result);
    } catch (e) {
      throw parseError(e, contract);
    }
  }

  /** Signs and submits a write; returns the contract's return value. */
  async send<T>(p: Promise<AssembledTransaction<T>>, contract: ContractName): Promise<T> {
    try {
      return await this.submit(await p);
    } catch (e) {
      throw parseError(e, contract);
    }
  }

  /**
   * Signs and submits an assembled write; returns the contract's return value.
   * `resimulate` is for a transaction whose authorization changed after it was
   * simulated (an RFQ fill with the maker's signature spliced in).
   */
  async submit<T>(tx: AssembledTransaction<T>, { resimulate = false } = {}): Promise<T> {
    const s = this.signer;
    if (!s) throw new Error("connect a wallet first");
    // The sponsor simulates again once every entry is signed, so a smart wallet never needs to.
    if (isSmartSigner(s)) return this.submitSponsored(tx, s);
    if (resimulate) await tx.simulate();
    const fee = Number(tx.built?.fee ?? 0) / 1e7;
    if (this.maxFee !== undefined && fee > this.maxFee) throw new FeeTooHighError(fee, this.maxFee);
    const sent = await tx.signAndSend();
    try {
      return unwrap(sent.result);
    } catch (e) {
      // The RPC occasionally reports SUCCESS without a return value; the
      // transaction did land, so fetch it again and decode the value.
      const res = sent.getTransactionResponse;
      if (!(e instanceof TypeError) || !res || !sent.sendTransactionResponse) throw e;
      if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
        // The SDK reads a failed transaction's (absent) return value; say what happened instead.
        throw new Error(`transaction failed on-chain (${sent.sendTransactionResponse.hash})`);
      }
      if (res.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw e;
      for (let i = 0; i < 3; i++) {
        const again = await this.server.getTransaction(sent.sendTransactionResponse.hash);
        if (again.status === rpc.Api.GetTransactionStatus.SUCCESS && again.returnValue) {
          return unwrap(tx.options.parseResultXdr(again.returnValue) as T);
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      throw e;
    }
  }

  private async submitSponsored<T>(tx: AssembledTransaction<T>, s: SmartSigner): Promise<T> {
    await s.authorize(tx as AssembledTransaction<unknown>);
    const op = tx.built?.operations[0];
    if (op?.type !== "invokeHostFunction") throw new Error("not a contract call");
    const { returnValue } = await s.sponsor({ func: op.func.toXdr("base64"), auth: (op.auth ?? []).map((e) => e.toXdr("base64")) });
    return unwrap(tx.options.parseResultXdr(returnValue ? xdr.ScVal.fromXdr(returnValue, "base64") : xdr.ScVal.scvVoid()) as T);
  }

  /** Simulates an arbitrary contract call (used for token reads). */
  async simulate(contractId: string, method: string, args: xdr.ScVal[] = []): Promise<unknown> {
    const tx = new TransactionBuilder(new Account(READ_SOURCE, "0"), {
      fee: BASE_FEE,
      networkPassphrase: this.deployment.networkPassphrase,
    })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(30)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw parseError(sim.error);
    return sim.result ? scValToNative(sim.result.retval) : undefined;
  }

  // ---- market data -------------------------------------------------------------

  async listSeries(): Promise<Series[]> {
    const count = Number(await this.read(this.core.series_count(), "core"));
    const out: Series[] = [];
    for (let start = 1; start <= count; start += 100) {
      const page = await this.read(this.core.list_series({ start, limit: 100 }), "core");
      out.push(...page.map(toSeries));
    }
    return out;
  }

  async spot(underlying: string): Promise<bigint> {
    return BigInt(await this.read(this.core.spot({ underlying }), "core"));
  }

  async fees() {
    return this.read(this.core.fees(), "core");
  }

  async settlement(seriesId: number) {
    return this.read(this.core.settlement({ series_id: seriesId }), "core");
  }

  async totals(seriesId: number) {
    return this.read(this.core.totals({ series_id: seriesId }), "core");
  }

  async positions(owner: string) {
    return this.read(this.core.positions({ owner }), "core");
  }

  async top(seriesId: number) {
    return this.read(this.book.top({ series_id: seriesId }), "orderbook");
  }

  async depth(seriesId: number, side: book.Side, levels = 10) {
    return this.read(this.book.depth({ series_id: seriesId, side, levels }), "orderbook");
  }

  async userOrders(owner: string) {
    return this.read(this.book.user_orders({ owner }), "orderbook");
  }

  async bookStats() {
    return this.read(this.book.stats(), "orderbook");
  }

  async seriesStats(seriesId: number) {
    return this.read(this.book.series_stats({ series_id: seriesId }), "orderbook");
  }

  async rfqStats() {
    return this.read(this.rfq.stats(), "rfq");
  }

  async vaultInfo(id: string) {
    return this.read(this.vault(id).info(), "vault");
  }

  async vaultRound(id: string) {
    return this.read(this.vault(id).round(), "vault");
  }

  async vaultPosition(id: string, user: string) {
    return this.read(this.vault(id).position({ user }), "vault");
  }

  async vaultAuction(id: string) {
    return this.read(this.vault(id).auction(), "vault");
  }

  async vaultHistory(id: string) {
    return this.read(this.vault(id).history(), "vault");
  }

  async tokenBalance(token: string, owner: string): Promise<bigint> {
    try {
      return BigInt((await this.simulate(token, "balance", [new Address(owner).toScVal()])) as bigint);
    } catch {
      return 0n; // no trustline / no account yet
    }
  }

  // ---- trading -------------------------------------------------------------------

  placeOrder(seriesId: number, side: book.Side, price: bigint, size: bigint, tif = book.TimeInForce.Gtc) {
    const owner = this.me();
    return this.send(this.book.place_order({ owner, series_id: seriesId, side, price, size, tif }), "orderbook");
  }

  sellToOpen(seriesId: number, price: bigint, size: bigint, tif = book.TimeInForce.Gtc) {
    const owner = this.me();
    return this.send(this.book.sell_to_open({ owner, series_id: seriesId, price, size, tif }), "orderbook");
  }

  cancelOrder(orderId: bigint) {
    return this.send(this.book.cancel_order({ owner: this.me(), order_id: orderId }), "orderbook");
  }

  write(seriesId: number, amount: bigint) {
    const me = this.me();
    return this.send(this.core.write({ writer: me, series_id: seriesId, amount, long_to: me }), "core");
  }

  close(seriesId: number, amount: bigint) {
    return this.send(this.core.close({ owner: this.me(), series_id: seriesId, amount }), "core");
  }

  settleSeries(seriesId: number) {
    return this.send(this.core.settle_series({ series_id: seriesId }), "core");
  }

  redeem(seriesId: number) {
    return this.send(this.core.redeem({ holder: this.me(), series_id: seriesId }), "core");
  }

  settleShort(seriesId: number) {
    return this.send(this.core.settle_short({ writer: this.me(), series_id: seriesId }), "core");
  }

  // ---- vaults --------------------------------------------------------------------

  vaultDeposit(id: string, amount: bigint) {
    return this.send(this.vault(id).deposit({ user: this.me(), amount }), "vault");
  }

  vaultWithdraw(id: string, shares: bigint) {
    return this.send(this.vault(id).withdraw({ user: this.me(), shares }), "vault");
  }

  vaultClaim(id: string) {
    return this.send(this.vault(id).claim({ user: this.me() }), "vault");
  }

  vaultCancelDeposit(id: string) {
    return this.send(this.vault(id).cancel_deposit({ user: this.me() }), "vault");
  }

  /**
   * Opens a round (anyone may, while the vault is idle) on the first of
   * `seriesIds`, best first, whose option is worth selling.
   */
  async vaultStart(id: string, seriesIds: number[]) {
    for (const seriesId of seriesIds) {
      try {
        return await this.send(this.vault(id).start_round({ caller: this.me(), series_id: seriesId }), "vault");
      } catch (e) {
        if (!(e instanceof KairosError && e.contract === "vault" && e.code === VAULT_VALUE_TOO_LOW)) throw e;
      }
    }
    throw new KairosError("no listed option is worth selling yet", VAULT_VALUE_TOO_LOW, "vault");
  }

  /**
   * Buys `amount` options from the vault's auction, paying exactly `price`
   * per option (it must be at least the auction's price when it lands).
   */
  vaultBuy(id: string, amount: bigint, price: bigint) {
    return this.send(this.vault(id).buy({ buyer: this.me(), amount, price }), "vault");
  }

  /** Restarts a paused auction at today's spot (only after spot moved past the guard). */
  vaultReprice(id: string) {
    return this.send(this.vault(id).reprice(), "vault");
  }

  /** Settles the expired round (anyone may). */
  vaultSettle(id: string) {
    return this.send(this.vault(id).settle_round(), "vault");
  }

  // ---- accounts --------------------------------------------------------------------

  /** Classic assets (USDC, BTC, ETH test tokens) the account still needs a trustline for. */
  async missingTrustlines(owner: string): Promise<string[]> {
    // A contract account holds token balances directly; trustlines are for `G…` accounts.
    if (StrKey.isValidContract(owner)) return [];
    const issued = Object.values(this.deployment.assets).filter((a) => !a.native && a.issuer);
    try {
      const account = await this.server.getAccountEntry(owner);
      void account;
    } catch {
      return issued.map((a) => a.code);
    }
    const missing: string[] = [];
    for (const a of issued) {
      try {
        await this.server.getTrustline(owner, new Asset(a.code, a.issuer!));
      } catch {
        missing.push(a.code);
      }
    }
    return missing;
  }

  /** Adds trustlines for `codes` in one transaction signed by the connected wallet. */
  async addTrustlines(codes: string[]): Promise<void> {
    const s = this.signer;
    if (!s || isSmartSigner(s) || codes.length === 0) return;
    const account = await this.server.getAccount(s.address);
    const b = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: this.deployment.networkPassphrase });
    for (const code of codes) {
      const a = this.deployment.assets[code];
      b.addOperation(Operation.changeTrust({ asset: new Asset(a.code, a.issuer!) }));
    }
    const tx = b.setTimeout(60).build();
    const { signedTxXdr } = await s.signTransaction(tx.toXDR(), {
      networkPassphrase: this.deployment.networkPassphrase,
      address: s.address,
    });
    const sent = await this.server.sendTransaction(TransactionBuilder.fromXDR(signedTxXdr, this.deployment.networkPassphrase));
    if (sent.status === "ERROR") throw parseError(JSON.stringify(sent.errorResult));
    await this.server.pollTransaction(sent.hash);
  }

  private me(): string {
    if (!this.signer) throw new Error("connect a wallet first");
    return this.signer.address;
  }
}

/** Unwraps the bindings' `Result` wrapper when a method returns one. */
function unwrap<T>(v: T): T {
  const r = v as unknown as { isOk?: () => boolean; unwrap?: () => T };
  if (r && typeof r.isOk === "function" && typeof r.unwrap === "function") return r.unwrap();
  return v;
}

export { nativeToScVal };
