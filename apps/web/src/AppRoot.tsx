import { BookOpen, ChartCandlestick, Compass, Landmark, Wallet } from "lucide-react";
import { useEffect } from "react";
import { Link, NavLink, Navigate, Route, Routes } from "react-router-dom";
import { Account } from "@/components/Account";
import { Logo } from "@/components/kit";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { deployment } from "@/lib/deployment";
import { px } from "@/lib/format";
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
  return (
    <div className={cn("scrollbar-none flex items-center gap-4 overflow-x-auto text-xs whitespace-nowrap", className)}>
      {deployment.underlyings.map((u) => (
        <span key={u} className="text-muted-foreground">
          {u} <b className="num font-semibold text-foreground">{snapshot ? px(snapshot.spots[u]) : "—"}</b>
        </span>
      ))}
    </div>
  );
}

function Shell() {
  // The app is dark; the landing page and docs stay on paper.
  useEffect(() => {
    const html = document.documentElement;
    html.classList.add("dark");
    return () => {
      // Palettes that are dark on every page keep the class.
      if (html.dataset.palette !== "wisteria") html.classList.remove("dark");
    };
  }, []);

  return (
    <div className="min-h-dvh bg-background">
      <header className="sticky top-0 z-40 border-b bg-background">
        <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-3 px-3 sm:px-6">
          <Link to="/" aria-label="Kairos home">
            <Logo />
          </Link>
          <nav className="ml-6 hidden h-full items-stretch gap-5 md:flex">
            {NAV.map((n) => (
              <NavLink
                key={n.to}
                to={n.to}
                className={({ isActive }) =>
                  cn(
                    "flex items-center border-b-2 border-transparent pt-0.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground",
                    isActive && "border-signal text-foreground",
                  )
                }
              >
                {n.label}
              </NavLink>
            ))}
            <Link to="/docs" className="flex items-center pt-0.5 text-sm font-medium text-muted-foreground hover:text-foreground">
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
        <Spots className="border-t px-3 py-1.5 sm:px-6 lg:hidden" />
      </header>

      <main className="mx-auto max-w-[1440px] px-3 pt-4 pb-28 sm:px-6 sm:pt-6 md:pb-10">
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
                  "flex flex-col items-center gap-1 pt-2 pb-1 text-[11px] font-medium text-muted-foreground",
                  isActive && "text-signal",
                )
              }
            >
              <n.icon className="size-5" />
              {n.label}
            </NavLink>
          ))}
        </div>
      </nav>

      <Toaster position="top-center" richColors closeButton />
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
