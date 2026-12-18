/**
 * First-visit checklist: connect, get test funds, make a first trade. Each
 * step ticks itself off from live state; the strip hides once every step is
 * done, or when dismissed, and stays hidden.
 */
import { Check, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useAccount } from "@/lib/hooks";
import { passkeysEnabled } from "@/lib/passkey";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

const DONE_KEY = "kairos:getting-started-done";

export function GettingStarted() {
  const [hidden, setHidden] = useState(() => localStorage.getItem(DONE_KEY) === "1");
  if (hidden) return null;
  return (
    <Checklist
      onHide={() => {
        localStorage.setItem(DONE_KEY, "1");
        setHidden(true);
      }}
    />
  );
}

function Checklist({ onHide }: { onHide: () => void }) {
  const { wallet, balances, connect, fund } = useStore();
  const { positions, orders } = useAccount();
  const connected = !!wallet;
  const funded = (balances.USDC ?? 0n) > 0n;
  const traded = positions.length > 0 || orders.length > 0;
  useEffect(() => {
    if (connected && funded && traded) onHide();
  }, [connected, funded, traded, onHide]);

  return (
    <section aria-label="Getting started" className="mb-6 border-y sm:mb-8">
      <div className="flex items-center justify-between py-2">
        <h2 className="label">Getting started on testnet</h2>
        <button onClick={onHide} className="rounded-md p-1 text-muted-foreground hover:text-foreground" aria-label="Hide getting started">
          <X className="size-4" />
        </button>
      </div>
      <ol className="grid border-t md:grid-cols-3 md:divide-x">
        <Step n={1} done={connected} title="Connect a wallet">
          {passkeysEnabled ? (
            <>
              <Button size="sm" onClick={() => connect("new-passkey")}>
                Create a passkey wallet
              </Button>
              <Button size="sm" variant="ghost" onClick={() => connect("passkey")}>
                I have one
              </Button>
              <Button size="sm" variant="ghost" onClick={() => connect("kit")}>
                Browser wallet
              </Button>
            </>
          ) : (
            <Button size="sm" onClick={() => connect("kit")}>
              Connect a wallet
            </Button>
          )}
        </Step>
        <Step n={2} done={funded} title="Get test funds">
          <Button size="sm" disabled={!connected} onClick={() => void fund()}>
            Get test funds
          </Button>
        </Step>
        <Step n={3} done={traded} title="Make a first trade">
          <Button size="sm" variant="outline" asChild>
            <Link to="/app/trade">Buy an option</Link>
          </Button>
          <Button size="sm" variant="ghost" asChild>
            <Link to="/app/directional">Bet on direction</Link>
          </Button>
        </Step>
      </ol>
    </section>
  );
}

function Step({ n, done, title, children }: { n: number; done: boolean; title: string; children: ReactNode }) {
  return (
    <li className={cn("flex flex-col gap-3 border-b py-4 md:border-b-0 md:px-4 md:first:pl-0", done && "text-muted-foreground")}>
      <span className="flex items-center gap-2 text-sm font-medium">
        <span
          className={cn(
            "num flex size-5 items-center justify-center rounded-full border text-[11px]",
            done && "border-up bg-up text-background",
          )}
        >
          {done ? <Check className="size-3" strokeWidth={3} /> : n}
        </span>
        {title}
      </span>
      {!done && <div className="flex flex-wrap gap-2">{children}</div>}
    </li>
  );
}
