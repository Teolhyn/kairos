/**
 * App-wide state: wallet, Kairos client, live market snapshot and balances.
 * Chain actions report progress through sonner toasts.
 */
import { KairosClient, fromUnits, parseError } from "@kairos/sdk";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { deployment } from "./deployment";
import { relay, type Snapshot } from "./relay";
import { connectPasskeyWallet, createPasskeyWallet, disconnectPasskeyWallet } from "./passkey";
import { connectKit, disconnectKit, loadStoredWallet, signerFor, storeWallet, type StoredWallet } from "./wallet";

/** How to connect: a browser wallet, an existing passkey wallet, or a new one. */
export type ConnectHow = "kit" | "passkey" | "new-passkey";

interface Store {
  wallet?: StoredWallet;
  client: KairosClient;
  snapshot?: Snapshot;
  balances: Record<string, bigint>;
  connect(how: ConnectHow): Promise<void>;
  disconnect(): void;
  /** Adds any missing trustlines, then asks the faucet for test assets. */
  fund(): Promise<void>;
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
    async (how: ConnectHow) => {
      try {
        let w: StoredWallet;
        if (how === "kit") {
          w = await connectKit(deployment.networkPassphrase);
        } else if (how === "passkey") {
          w = { kind: "passkey", address: await connectPasskeyWallet() };
        } else {
          const id = toast.loading("Creating your wallet…");
          try {
            w = { kind: "passkey", address: await createPasskeyWallet() };
            toast.success("Wallet created. Get test funds from the account menu.", { id });
          } catch (e) {
            toast.dismiss(id);
            throw e;
          }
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
    void disconnectPasskeyWallet();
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

  const fund = useCallback(async () => {
    if (!wallet) return;
    await act(
      "Getting test funds",
      async () => {
        const missing = await client.missingTrustlines(wallet.address);
        if (missing.length) await client.addTrustlines(missing);
        return relay.faucet(wallet.address);
      },
      ({ amounts }) => `Sent ${Object.entries(amounts).map(([code, n]) => `${Number(n).toLocaleString()} ${code}`).join(", ")}`,
    );
  }, [wallet, client, act]);

  const value: Store = { wallet, client, snapshot, balances, connect, disconnect, fund, refresh, act, notify, tick };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore outside StoreProvider");
  return s;
}

export const bal = (b: Record<string, bigint>, code: string, digits = 2) => fromUnits(b[code] ?? 0n, digits);
