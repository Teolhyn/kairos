import type { Order, Position } from "@kairos/sdk";
import { useEffect, useState } from "react";
import type { SeriesView } from "./relay";
import { useStore } from "./store";

/** The connected account's core positions and open book orders. */
export function useAccount() {
  const { wallet, client, tick } = useStore();
  const [positions, setPositions] = useState<Position[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  useEffect(() => {
    if (!wallet) {
      setPositions([]);
      setOrders([]);
      return;
    }
    let live = true;
    const load = () => {
      client.positions(wallet.address).then((p) => live && setPositions(p)).catch(() => undefined);
      client.userOrders(wallet.address).then((o) => live && setOrders(o)).catch(() => undefined);
    };
    load();
    const t = setInterval(load, 20_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [wallet, client, tick]);
  return { positions, orders };
}

/** Re-renders every `ms` for countdowns. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() / 1000), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export const isVanilla = (s: SeriesView) => s.kind === 0 || s.kind === 1;

/** Max a long can ever pay (USD per option); used for risk numbers. */
export function maxPayout(s: SeriesView): number {
  if (s.kind === 1) return s.strike;
  if (s.kind === 2 || s.kind === 3) return s.strike2 - s.strike;
  return Infinity;
}

export function pnlAtExpiry(s: SeriesView, spot: number, premium: number, long: boolean): number {
  let v = 0;
  if (s.kind === 0) v = Math.max(spot - s.strike, 0);
  else if (s.kind === 1) v = Math.max(s.strike - spot, 0);
  else if (s.kind === 2) v = Math.min(Math.max(spot - s.strike, 0), s.strike2 - s.strike);
  else v = Math.min(Math.max(s.strike2 - spot, 0), s.strike2 - s.strike);
  return long ? v - premium : premium - v;
}

/** Tracks a CSS media query, e.g. `useMediaQuery("(min-width: 1024px)")`. */
export function useMediaQuery(query: string) {
  const [match, setMatch] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return match;
}
