import { BookOpen, ChartCandlestick, Compass, Landmark, Wallet } from "lucide-react";
import { Link, NavLink, Navigate, Route, Routes } from "react-router-dom";
import { Account } from "@/components/Account";
import { GettingStarted } from "@/components/GettingStarted";
import { Logo } from "@/components/kit";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { deployment } from "@/lib/deployment";
import { px } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import { StoreProvider, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import Directional from "@/pages/Directional";
import Portfolio from "@/pages/Portfolio";
import Trade from "@/pages/Trade";
import Vaults from "@/pages/Vaults";

const NAV = [
  { to: "/app/trade", label: "Trade", icon: ChartCandlestick },
  { to: "/app/directional", label: "Directional", icon: Compass },
  { to: "/app/vaults", label: "Vaults", icon: Landmark },
  { to: "/app/portfolio", label: "Portfolio", icon: Wallet },
];

/** Oracle spots for every underlying; scrolls sideways when space runs out. */
function Spots({ className }: { className?: string }) {
  const { snapshot } = useStore();
  const now = useNow(10_000);
  // The relay refreshes every 20 s; a minute without an update means it is down.
  const live = !!snapshot && now - snapshot.updatedAt / 1000 < 60;
  return (
    <div
      className={cn("scrollbar-none flex items-center gap-4 overflow-x-auto text-xs whitespace-nowrap", className)}
      aria-label="Oracle prices in USD"
      title="Oracle prices in USD"
    >
      <span className="label flex items-center gap-1.5" title={live ? "Prices and books are live" : "The relay has not updated recently"}>
        <span className={cn("size-1.5 rounded-full", live ? "bg-up" : "bg-down")} />
        Testnet
      </span>
      {deployment.underlyings.map((u) => (
        <span key={u} className="label">
          {u} <b className="num ml-1 font-normal text-foreground">{snapshot ? `$${px(snapshot.spots[u])}` : "–"}</b>
        </span>
      ))}
    </div>
  );
}

function Shell() {
  return (
    <div className="min-h-dvh bg-background">
      <header className="sticky top-0 z-40 border-b bg-background">
        <div className="mx-auto flex h-16 max-w-[1480px] items-center gap-3 px-3 sm:px-6">
          <Link to="/" aria-label="Kairos home">
            <Logo />
          </Link>
          <nav className="ml-8 hidden h-full items-stretch gap-6 md:flex">
            {NAV.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                className={({ isActive }) =>
                  cn(
                    "-mb-px flex items-center border-b border-transparent text-[13px] text-muted-foreground transition-colors hover:text-foreground",
                    isActive && "border-foreground text-foreground",
                  )
                }
              >
                {n.label}
              </NavLink>
            ))}
            <Link to="/docs" className="flex items-center text-[13px] text-muted-foreground hover:text-foreground">
              Docs
            </Link>
          </nav>
          <Spots className="ml-auto hidden lg:flex" />
          <div className="ml-auto flex items-center gap-1 lg:ml-4">
            <Link to="/docs" className="rounded-md p-2 text-muted-foreground hover:text-foreground md:hidden" aria-label="Docs">
              <BookOpen className="size-4" />
            </Link>
            <Account />
          </div>
        </div>
        <Spots className="border-t px-3 py-2 sm:px-6 lg:hidden" />
      </header>

      <main className="mx-auto max-w-[1480px] px-3 pt-5 pb-28 sm:px-6 sm:pt-8 md:pb-12">
        <GettingStarted />
        <Routes>
          <Route path="trade" element={<Trade />} />
          <Route path="directional" element={<Directional />} />
          <Route path="vaults" element={<Vaults />} />
          <Route path="portfolio" element={<Portfolio />} />
          <Route path="*" element={<Navigate to="trade" replace />} />
        </Routes>
      </main>

      {/* Mobile tab bar */}
      <nav className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t bg-background md:hidden">
        <div className="grid grid-cols-4">
          {NAV.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              className={({ isActive }) =>
                cn(
                  "relative flex flex-col items-center gap-1 pt-2.5 pb-1 text-[10px] text-muted-foreground",
                  isActive && "text-foreground before:absolute before:top-0 before:h-px before:w-8 before:bg-foreground",
                )
              }
            >
              <n.icon className="size-[18px]" strokeWidth={1.5} />
              {n.label}
            </NavLink>
          ))}
        </div>
      </nav>

      <Toaster position="top-center" closeButton />
    </div>
  );
}

export default function AppRoot() {
  return (
    <StoreProvider>
      <TooltipProvider delayDuration={200}>
        <Shell />
      </TooltipProvider>
    </StoreProvider>
  );
}
