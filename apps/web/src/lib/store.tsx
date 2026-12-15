/**
 * App-wide state: wallet, Kairos client, live market snapshot and balances.
 * Chain actions report progress through sonner toasts.
 */
import { KairosClient, fromUnits, parseError } from "@kairos/sdk";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { deployment } from "./deployment";
import { relay, type Snapshot } from "./relay";
import { burnerKeypair, connectKit, disconnectKit, loadStoredWallet, signerFor, storeWallet, type StoredWallet } from "./wallet";

interface Store {
  wallet?: StoredWallet;
  client: KairosClient;
  snapshot?: Snapshot;
  balances: Record<string, bigint>;
  connect(kind: "kit" | "burner"): Promise<void>;
  disconnect(): void;
  refresh(): void;
  /** Runs a chain action with pending / success / error toasts. Returns undefined on failure. */
  act<T>(label: string, fn: () => Promise<T>, success?: (r: T) => string): Promise<T | undefined>;
  notify(kind: "ok" | "error", text: string): void;
  tick: number;
}

const Ctx = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [wallet, setWallet] = useState<StoredWallet | undefined>(loadStoredWallet);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [balances, setBalances] = useState<Record<string, bigint>>({});
  const [tick, setTick] = useState(0);

  const client = useMemo(
    () => new KairosClient(deployment, wallet ? signerFor(wallet, deployment.networkPassphrase) : undefined),
    [wallet],
  );

  const notify = useCallback((kind: "ok" | "error", text: string) => {
    if (kind === "ok") toast.success(text);
    else toast.error(text);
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
      const id = toast.loading(`${label}…`);
      try {
        const r = await fn();
        toast.success(success ? success(r) : `${label}: done`, { id });
        setTick((x) => x + 1);
        return r;
      } catch (e) {
        toast.error(label, { id, description: parseError(e).message });
        return undefined;
      }
    },
    [],
  );

  const value: Store = { wallet, client, snapshot, balances, connect, disconnect, refresh, act, notify, tick };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore outside StoreProvider");
  return s;
}

export const bal = (b: Record<string, bigint>, code: string, digits = 2) => fromUnits(b[code] ?? 0n, digits);
