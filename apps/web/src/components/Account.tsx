import { useEffect, useRef, useState } from "react";
import { deployment, explorer } from "../lib/deployment";
import { short } from "../lib/format";
import { relay } from "../lib/relay";
import { bal, useStore } from "../lib/store";

/** Wallet button + menu: balances, trustlines, faucet, disconnect. */
export function Account() {
  const { wallet, connect, disconnect, balances, client, act, tick } = useStore();
  const [open, setOpen] = useState(false);
  const [missing, setMissing] = useState<string[]>([]);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!wallet) return;
    client.missingTrustlines(wallet.address).then(setMissing).catch(() => undefined);
  }, [wallet, client, tick]);

  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  if (!wallet) {
    return (
      <div className="account" ref={ref}>
        <button onClick={() => setOpen((o) => !o)}>Connect</button>
        {open && (
          <div className="menu">
            <button className="m-act" onClick={() => (setOpen(false), connect("kit"))}>
              Browser wallet <span className="muted">· Freighter, xBull, Lobstr…</span>
            </button>
            <button className="m-act" onClick={() => (setOpen(false), connect("burner"))}>
              Burner key <span className="muted">· testnet, stored in this browser</span>
            </button>
            <p className="m-note">Testnet only. A burner is funded with XLM by friendbot; use the faucet for test USDC, BTC and ETH.</p>
          </div>
        )}
      </div>
    );
  }

  const trust = () => act("Add trustlines", () => client.addTrustlines(missing));
  const drip = () =>
    act(
      "Faucet",
      () => relay.faucet(wallet.address),
      () => "Faucet: test USDC, BTC and ETH sent",
    );

  return (
    <div className="account" ref={ref}>
      <button onClick={() => setOpen((o) => !o)}>
        <span className="dot" />
        {short(wallet.address)}
      </button>
      {open && (
        <div className="menu">
          {Object.keys(deployment.assets).map((code) => (
            <div className="m-row" key={code}>
              <span>{code}</span>
              <span>{bal(balances, code, code === "BTC" ? 4 : 2)}</span>
            </div>
          ))}
          {missing.length > 0 ? (
            <button className="m-act" onClick={trust}>
              Add trustlines <span className="muted">· {missing.join(", ")}</span>
            </button>
          ) : (
            <button className="m-act" onClick={drip}>
              Get test funds <span className="muted">· 25k USDC, 0.5 BTC, 5 ETH</span>
            </button>
          )}
          <a className="m-act" style={{ display: "block", padding: "12px 16px", textDecoration: "none", borderBottom: "1px solid var(--d-rule)" }} href={explorer("account", wallet.address)} target="_blank" rel="noreferrer">
            View on explorer ↗
          </a>
          <button className="m-act" onClick={() => (setOpen(false), disconnect())}>
            Disconnect <span className="muted">· {wallet.kind}</span>
          </button>
        </div>
      )}
    </div>
  );
}
