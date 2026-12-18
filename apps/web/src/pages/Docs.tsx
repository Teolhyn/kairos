import { marked } from "marked";
import { useEffect } from "react";
import { NavLink, useParams } from "react-router-dom";
import { SiteHeader } from "@/components/SiteHeader";
import { cn } from "@/lib/utils";
import arch from "../../../../docs/ARCHITECTURE.md?raw";
import fees from "../../../../docs/FEES.md?raw";
import start from "../../../../docs/GETTING-STARTED.md?raw";
import how from "../../../../docs/HOW-IT-WORKS.md?raw";
import mm from "../../../../docs/MARKET-MAKING.md?raw";
import risks from "../../../../docs/RISKS.md?raw";
import vaultBot from "../../../../docs/VAULT-BOT.md?raw";
import yieldDoc from "../../../../docs/YIELD.md?raw";

const PAGES = [
  { slug: "", title: "Getting started", md: start },
  { slug: "how-it-works", title: "How it works", md: how },
  { slug: "yield", title: "Where the yield comes from", md: yieldDoc },
  { slug: "fees", title: "Fees", md: fees },
  { slug: "risks", title: "Risks & trust", md: risks },
  { slug: "market-making", title: "Run a market maker", md: mm },
  { slug: "vault-bot", title: "Run the vault bot", md: vaultBot },
  { slug: "architecture", title: "Architecture", md: arch },
];

export default function Docs() {
  const { "*": slug = "" } = useParams();
  const page = PAGES.find((p) => p.slug === slug) ?? PAGES[0];
  // Docs are our own markdown from the repo, bundled at build time.
  const html = marked.parse(page.md.replace("(#yield)", "(/docs/yield)").replace("(VAULT-BOT.md)", "(/docs/vault-bot)"), { async: false }) as string;
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [page.slug]);

  const link = (p: (typeof PAGES)[number], compact = false) => (
    <NavLink
      key={p.slug}
      to={`/docs${p.slug ? `/${p.slug}` : ""}`}
      end
      className={({ isActive }) =>
        cn(
          "relative flex items-baseline gap-2 rounded-md text-sm transition-colors",
          compact ? "shrink-0 border px-3 py-1.5" : "px-2 py-1.5",
          isActive
            ? compact
              ? "border-foreground text-foreground"
              : "text-foreground before:absolute before:inset-y-1 before:left-0 before:w-0.5 before:bg-foreground" : "text-muted-foreground hover:text-foreground",
        )
      }
    >
      {p.title}
    </NavLink>
  );

  return (
    <div className="min-h-dvh bg-background">
      <SiteHeader />
      <div className="mx-auto grid max-w-[1240px] grid-cols-1 gap-8 px-4 py-6 sm:px-6 sm:py-10 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-12">
        <aside className="min-w-0 lg:sticky lg:top-24 lg:self-start">
          <nav className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4 lg:hidden">{PAGES.map((p) => link(p, true))}</nav>
          <nav className="hidden gap-0.5 lg:grid">{PAGES.map((p) => link(p))}</nav>
        </aside>
        <article
          className="prose min-w-0 max-w-[72ch] break-words prose-headings:font-semibold prose-headings:tracking-[-0.03em] prose-h1:text-5xl prose-h1:tracking-[-0.045em] prose-code:font-mono prose-code:text-[0.85em] prose-th:font-mono prose-th:text-[11px] prose-th:font-normal prose-th:text-muted-foreground prose-a:decoration-up prose-a:decoration-2 prose-a:underline-offset-4 prose-code:before:content-none prose-code:after:content-none prose-pre:overflow-x-auto prose-table:block prose-table:overflow-x-auto sm:prose-table:table "
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </div>
  );
}
