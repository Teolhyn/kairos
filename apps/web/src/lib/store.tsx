/**
 * App-wide state: wallet, Kairos client, live market snapshot, balances and
 * a tiny toast queue. One context keeps the pages simple.
 */
import { KairosClient, fromUnits, parseError } from "@kairos/sdk";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { deployment } from "./deployment";
import { relay, type Snapshot } from "./relay";
import { burnerKeypair, connectKit, disconnectKit, loadStoredWallet, signerFor, storeWallet, type StoredWallet } from "./wallet";

export interface Toast {
  id: number;
  kind: "pending" | "ok" | "error";
  text: string;
  link?: string;
}

interface Store {
  wallet?: StoredWallet;
  client: KairosClient;
  snapshot?: Snapshot;
  balances: Record<string, bigint>;
  toasts: Toast[];
  connect(kind: "kit" | "burner"): Promise<void>;
  disconnect(): void;
  refresh(): void;
  /** Runs a chain action with pending / success / error toasts. Returns undefined on failure. */
  act<T>(label: string, fn: () => Promise<T>, success?: (r: T) => string): Promise<T | undefined>;
  notify(kind: Toast["kind"], text: string): void;
  tick: number;
}

const Ctx = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [wallet, setWallet] = useState<StoredWallet | undefined>(loadStoredWallet);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [balances, setBalances] = useState<Record<string, bigint>>({});
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);

  const client = useMemo(
    () => new KairosClient(deployment, wallet ? signerFor(wallet, deployment.networkPassphrase) : undefined),
    [wallet],
  );

  const notify = useCallback((kind: Toast["kind"], text: string) => {
    const id = ++seq.current;
    setToasts((t) => [...t.slice(-3), { id, kind, text }]);
    if (kind !== "pending") setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6_000);
    return id;
  }, []);

  const refresh = useCallback(() => setTick((t) => t + 1), []);

  // Market snapshot from the relay.
  useEffect(() => {
    let live = true;
    const load = () => relay.markets().then((s) => live && setSnapshot(s)).catch(() => undefined);
    load();
    const t = setInterval(load, 15_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [tick]);

  // Wallet balances.
  useEffect(() => {
    if (!wallet) return setBalances({});
    let live = true;
    Promise.all(
      Object.values(deployment.assets).map(async (a) => [a.code, await client.tokenBalance(a.contract, wallet.address)] as const),
    ).then((rows) => live && setBalances(Object.fromEntries(rows)));
    return () => {
      live = false;
    };
  }, [wallet, client, tick]);

  const connect = useCallback(
    async (kind: "kit" | "burner") => {
      try {
        let w: StoredWallet;
        if (kind === "kit") {
          w = await connectKit(deployment.networkPassphrase);
        } else {
          const kp = burnerKeypair();
          w = { kind: "burner", address: kp.publicKey() };
          // Fund a fresh burner with friendbot (XLM for fees).
          await fetch(`${deployment.friendbotUrl}?addr=${kp.publicKey()}`).catch(() => undefined);
        }
        storeWallet(w);
        setWallet(w);
      } catch (e) {
        notify("error", parseError(e).message);
      }
    },
    [notify],
  );

  const disconnect = useCallback(() => {
    void disconnectKit(deployment.networkPassphrase);
    storeWallet(undefined);
    setWallet(undefined);
  }, []);

  const act = useCallback(
    async <T,>(label: string, fn: () => Promise<T>, success?: (r: T) => string) => {
      const id = notify("pending", `${label}…`);
      try {
        const r = await fn();
        setToasts((t) => t.filter((x) => x.id !== id));
        notify("ok", success ? success(r) : `${label}: done`);
        setTick((x) => x + 1);
        return r;
      } catch (e) {
        setToasts((t) => t.filter((x) => x.id !== id));
        notify("error", `${label}: ${parseError(e).message}`);
        return undefined;
      }
    },
    [notify],
  );

  const value: Store = { wallet, client, snapshot, balances, toasts, connect, disconnect, refresh, act, notify, tick };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore outside StoreProvider");
  return s;
}

export const bal = (b: Record<string, bigint>, code: string, digits = 2) => fromUnits(b[code] ?? 0n, digits);
