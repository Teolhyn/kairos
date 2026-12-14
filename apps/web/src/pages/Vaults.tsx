import { fromUnits, toUnits, type UserPosition } from "@kairos/sdk";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { countdown, expiryLabel, nf, pct, px } from "../lib/format";
import { useNow } from "../lib/hooks";
import { relay, type VaultRow } from "../lib/relay";
import { bal, useStore } from "../lib/store";

const n7 = (v: string | bigint | number | undefined) => Number(v ?? 0) / 1e7;

/** Realized APR from on-chain round history: compounded pps growth, annualized. */
function realizedApr(v: VaultRow): number | undefined {
  const h = v.history;
  if (!h.length) return undefined;
  const first = h[h.length - 1];
  const last = h[0];
  const ordered = Number(first.started_at) <= Number(last.started_at) ? [first, last] : [last, first];
  const growth = n7(ordered[1].pps_end) / n7(ordered[0].pps_start);
  const secs = Number(ordered[1].expiry) - Number(ordered[0].started_at);
  if (secs <= 0) return undefined;
  return Math.pow(growth, (365 * 86_400) / secs) - 1;
}

export default function Vaults() {
  const { tick } = useStore();
  const [vaults, setVaults] = useState<VaultRow[]>();
  useEffect(() => {
    let live = true;
    const load = () => relay.vaults().then((v) => live && setVaults(v)).catch(() => undefined);
    load();
    const t = setInterval(load, 20_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [tick]);

  return (
    <div className="page">
      <div className="page-head">
        <h1>Vaults</h1>
        <p>
          Each vault writes out-of-the-money options against its deposits every round and sells them to market makers over
          RFQ. The premium is the yield. Deposits and withdrawals made during a live round are queued and settle at the next
          round boundary. <Link to="/docs/yield">How the yield works →</Link>
        </p>
      </div>
      <div className="vaults">
        {!vaults ? <div className="panel empty">Loading vaults…</div> : vaults.map((v) => <VaultCard key={v.id} v={v} />)}
      </div>
    </div>
  );
}

function VaultCard({ v }: { v: VaultRow }) {
  const { wallet, client, act, balances, snapshot, tick } = useStore();
  const now = useNow(10_000);
  const [pos, setPos] = useState<UserPosition>();
  const [amount, setAmount] = useState("");
  const [mode, setMode] = useState<"deposit" | "withdraw">("deposit");

  useEffect(() => {
    if (!wallet) return setPos(undefined);
    client.vaultPosition(v.id, wallet.address).then(setPos).catch(() => undefined);
  }, [wallet, client, v.id, tick]);

  const spot = snapshot?.spots[v.underlying] ?? 0;
  const usd = v.asset === "USDC" ? 1 : snapshot?.spots[v.asset] ?? 0;
  const tvl = n7(v.info.total_assets);
  const apr = realizedApr(v);
  const round = v.info.round_active ? v.round : undefined;
  const lastPremiums = [...v.history].reverse().slice(-24);
  const maxP = Math.max(1e-9, ...lastPremiums.map((h) => Math.abs(n7(h.premium) - n7(h.loss))));

  const submit = async () => {
    const units = toUnits(amount || "0");
    if (units <= 0n) return;
    if (mode === "deposit") {
      await act(`Deposit ${amount} ${v.asset}`, () => client.vaultDeposit(v.id, units), () => (round ? "Deposit queued for next round" : "Deposited"));
    } else {
      await act(`Withdraw ${amount} shares`, () => client.vaultWithdraw(v.id, units), () => (round ? "Withdrawal queued until the round settles" : "Withdrawn"));
    }
    setAmount("");
  };

  return (
    <article className="vault">
      <div>
        <p className="muted mono" style={{ margin: "0 0 10px", fontSize: 11, textTransform: "uppercase", letterSpacing: ".05em" }}>
          {v.strategy === "call" ? "Covered call" : "Cash-secured put"} · {v.asset}
        </p>
        <h2>{v.name}</h2>
        <p className="hint">
          {v.strategy === "call"
            ? `Holds ${v.asset} and sells calls at least ${v.info.params.min_otm_bps / 100}% above spot. It earns premium in ${v.asset}, and gives up any rally beyond the strike.`
            : `Holds USDC and sells ${v.underlying} puts at least ${v.info.params.min_otm_bps / 100}% below spot. It earns premium in USDC, and buys ${v.underlying} at the strike if price falls below it.`}
        </p>
        <div className="big">{apr !== undefined ? pct(apr) : "—"}</div>
        <span className="muted">realized APR · {v.history.length} rounds</span>
      </div>

      <div>
        <div className="stat-row">
          <div>
            <small>TVL</small>
            <b>
              {nf(tvl, 2)} {v.asset}
            </b>
          </div>
          <div>
            <small>≈ USD</small>
            <b>${nf(tvl * usd, 0)}</b>
          </div>
          <div>
            <small>Share price</small>
            <b>{n7(v.info.pps).toFixed(4)}</b>
          </div>
          <div>
            <small>Queued</small>
            <b>{nf(n7(v.info.pending_deposits), 2)}</b>
          </div>
        </div>
        {round ? (
          <>
            <div className="kv">
              <span>Live round #{round.index}</span>
              <span>
                {v.underlying} {px(n7(round.strike))} {v.strategy === "call" ? "C" : "P"} · {expiryLabel(Number(round.expiry))}
              </span>
            </div>
            <div className="kv">
              <span>Options sold</span>
              <span>{nf(n7(round.amount), 2)}</span>
            </div>
            <div className="kv">
              <span>Premium kept</span>
              <span className="pos">
                +{nf(n7(round.premium), 4)} {v.asset}
              </span>
            </div>
            <div className="kv">
              <span>Strike distance · settles in</span>
              <span>
                {spot ? pct(n7(round.strike) / spot - 1) : "—"} · {countdown(Number(round.expiry), now)}
              </span>
            </div>
          </>
        ) : (
          <div className="kv">
            <span>Round</span>
            <span className="muted">idle · instant deposits and withdrawals</span>
          </div>
        )}
        <div style={{ marginTop: 16 }}>
          <span className="muted" style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: ".05em" }}>
            Round history · net premium
          </span>
          <div className="timeline">
            {lastPremiums.length === 0 ? (
              <span className="muted" style={{ fontSize: 12 }}>
                No completed rounds yet.
              </span>
            ) : (
              lastPremiums.map((h) => {
                const net = n7(h.premium) - n7(h.loss);
                return (
                  <i
                    key={h.index}
                    className={net < 0 ? "loss" : ""}
                    style={{ height: `${Math.max(8, (Math.abs(net) / maxP) * 100)}%` }}
                    title={`#${h.index}: premium ${n7(h.premium).toFixed(4)}, paid out ${n7(h.loss).toFixed(4)}`}
                  />
                );
              })
            )}
          </div>
        </div>
      </div>

      <div>
        <div className="tabs full" style={{ marginBottom: 12 }}>
          <button className={mode === "deposit" ? "on" : ""} onClick={() => setMode("deposit")}>
            Deposit
          </button>
          <button className={mode === "withdraw" ? "on" : ""} onClick={() => setMode("withdraw")}>
            Withdraw
          </button>
        </div>
        <div className="field">
          <label>
            <span>{mode === "deposit" ? v.asset : "Shares"}</span>
            <span
              style={{ cursor: "pointer" }}
              onClick={() => setAmount(mode === "deposit" ? bal(balances, v.asset, 7).replace(/,/g, "") : fromUnits(BigInt(pos?.shares ?? 0n)))}
            >
              max {mode === "deposit" ? bal(balances, v.asset, 2) : fromUnits(BigInt(pos?.shares ?? 0n), 4)}
            </span>
          </label>
          <input inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <button className={`go ${wallet ? "" : "off"}`} disabled={!wallet} onClick={submit}>
          {!wallet ? "Connect a wallet" : mode === "deposit" ? (round ? "Queue deposit" : "Deposit") : round ? "Queue withdrawal" : "Withdraw"}
        </button>
        {pos && (
          <div style={{ marginTop: 14 }}>
            <div className="kv">
              <span>Your shares</span>
              <span>{fromUnits(BigInt(pos.shares), 4)}</span>
            </div>
            <div className="kv">
              <span>Value</span>
              <span>
                {fromUnits(BigInt(pos.assets), 4)} {v.asset}
              </span>
            </div>
            {BigInt(pos.pending_deposit) > 0n && (
              <div className="kv">
                <span>Queued deposit</span>
                <span>
                  {fromUnits(BigInt(pos.pending_deposit), 4)}{" "}
                  <button className="ghost" onClick={() => act("Cancel deposit", () => client.vaultCancelDeposit(v.id))}>
                    cancel
                  </button>
                </span>
              </div>
            )}
            {BigInt(pos.queued_shares) > 0n && (
              <div className="kv">
                <span>Queued withdrawal</span>
                <span>{fromUnits(BigInt(pos.queued_shares), 4)} shares</span>
              </div>
            )}
            {BigInt(pos.claimable) > 0n && (
              <div className="kv">
                <span>Claimable</span>
                <span>
                  {fromUnits(BigInt(pos.claimable), 4)}{" "}
                  <button className="ghost" onClick={() => act("Claim", () => client.vaultClaim(v.id))}>
                    claim
                  </button>
                </span>
              </div>
            )}
          </div>
        )}
        <p className="hint" style={{ marginTop: 12 }}>
          Fee: 10% of premium earned. There are no deposit, withdrawal or management fees.
        </p>
      </div>
    </article>
  );
}
