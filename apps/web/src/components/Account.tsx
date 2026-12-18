import { Droplets, ExternalLink, Fingerprint, LogOut, Plus, Wallet } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { deployment, explorer } from "@/lib/deployment";
import { short } from "@/lib/format";
import { passkeysEnabled } from "@/lib/passkey";
import { relay } from "@/lib/relay";
import { bal, useStore } from "@/lib/store";

/** Wallet button + menu: balances, trustlines, faucet, disconnect. */
export function Account() {
  const { wallet, connect, disconnect, balances, client, act, tick } = useStore();
  const [missing, setMissing] = useState<string[]>([]);

  useEffect(() => {
    if (!wallet) return;
    client.missingTrustlines(wallet.address).then(setMissing).catch(() => undefined);
  }, [wallet, client, tick]);

  if (!wallet) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm">
            <Wallet /> Connect
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          {passkeysEnabled && (
            <>
              <Choice icon={<Fingerprint />} title="Create a passkey wallet" note="Face ID, Touch ID or a security key. No extension, no fees." onSelect={() => connect("new-passkey")} />
              <Choice icon={<Fingerprint />} title="Use my passkey" note="Sign in to a passkey wallet you already made" onSelect={() => connect("passkey")} />
              <DropdownMenuSeparator />
            </>
          )}
          <Choice icon={<Wallet />} title="Browser wallet" note="Freighter, xBull, Lobstr…" onSelect={() => connect("kit")} />
          <DropdownMenuSeparator />
          <p className="px-2 py-1.5 text-xs leading-relaxed text-muted-foreground">
            Testnet only. Kairos pays the fees of passkey wallets; browser wallets pay their own in test XLM.
          </p>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  const trust = () => act("Add trustlines", () => client.addTrustlines(missing));
  const drip = () => act("Faucet", () => relay.faucet(wallet.address), () => "Test funds sent");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="num">
          <span className="size-2 rounded-full bg-up" />
          {short(wallet.address)}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">Balances</DropdownMenuLabel>
        <div className="grid grid-cols-2 gap-x-4 gap-y-1 px-2 pb-2 text-sm">
          {Object.keys(deployment.assets).map((code) => (
            <div key={code} className="flex justify-between">
              <span className="text-muted-foreground">{code}</span>
              <span className="num">{bal(balances, code, code === "BTC" ? 4 : 2)}</span>
            </div>
          ))}
        </div>
        <DropdownMenuSeparator />
        {missing.length > 0 ? (
          <DropdownMenuItem onSelect={trust}>
            <Plus /> Add trustlines <span className="ml-auto text-xs text-muted-foreground">{missing.join(", ")}</span>
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={drip}>
            <Droplets /> Get test funds{" "}
            <span className="ml-auto text-xs text-muted-foreground">{wallet.kind === "passkey" ? "USDC and XLM" : "USDC, BTC, ETH…"}</span>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem asChild>
          <a href={explorer("account", wallet.address)} target="_blank" rel="noreferrer">
            <ExternalLink /> View on explorer
          </a>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={disconnect} variant="destructive">
          <LogOut /> Disconnect <span className="ml-auto text-xs">{wallet.kind === "passkey" ? "passkey" : "browser wallet"}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Choice({ icon, title, note, onSelect }: { icon: ReactNode; title: string; note: string; onSelect: () => void }) {
  return (
    <DropdownMenuItem onSelect={onSelect} className="flex-col items-start gap-0.5 py-2">
      <span className="flex items-center gap-2 font-medium [&_svg]:size-4">
        {icon} {title}
      </span>
      <span className="text-xs text-muted-foreground">{note}</span>
    </DropdownMenuItem>
  );
}
