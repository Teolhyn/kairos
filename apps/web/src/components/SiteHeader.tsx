import { Menu } from "lucide-react";
import { Link } from "react-router-dom";
import { Logo } from "@/components/kit";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

const LINKS = [
  { href: "/#venue", label: "Venue" },
  { href: "/#yield", label: "Yield" },
  { href: "/#fees", label: "Fees" },
  { href: "/docs", label: "Docs" },
];

/** Header for the public (paper) pages: landing and docs. */
export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b bg-background">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4 sm:h-16 sm:px-6">
        <Link to="/" aria-label="Kairos home">
          <Logo />
        </Link>
        <nav className="ml-6 hidden items-center gap-6 text-sm md:flex">
          {LINKS.map((l) =>
            l.href.startsWith("/#") ? (
              <a key={l.href} href={l.href} className="text-muted-foreground transition-colors hover:text-foreground">
                {l.label}
              </a>
            ) : (
              <Link key={l.href} to={l.href} className="text-muted-foreground transition-colors hover:text-foreground">
                {l.label}
              </Link>
            ),
          )}
        </nav>
        <Button asChild size="sm" className="ml-auto">
          <Link to="/app/trade">Open the app</Link>
        </Button>
        <Sheet>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon" className="md:hidden" aria-label="Menu">
              <Menu />
            </Button>
          </SheetTrigger>
          <SheetContent side="right" className="w-72">
            <SheetHeader>
              <SheetTitle>
                <Logo />
              </SheetTitle>
            </SheetHeader>
            <nav className="grid gap-1 px-4">
              {LINKS.map((l) => (
                <a key={l.href} href={l.href} className="rounded-md px-2 py-2 text-base hover:bg-accent">
                  {l.label}
                </a>
              ))}
            </nav>
          </SheetContent>
        </Sheet>
      </div>
    </header>
  );
}
