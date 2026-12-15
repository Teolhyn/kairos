import { marked } from "marked";
import { useEffect } from "react";
import { NavLink, useParams } from "react-router-dom";
import { SiteHeader } from "@/components/SiteHeader";
import { cn } from "@/lib/utils";
import arch from "../../../../docs/ARCHITECTURE.md?raw";
import fees from "../../../../docs/FEES.md?raw";
import how from "../../../../docs/HOW-IT-WORKS.md?raw";
import risks from "../../../../docs/RISKS.md?raw";
import yieldDoc from "../../../../docs/YIELD.md?raw";

const PAGES = [
  { slug: "", title: "How it works", md: how },
  { slug: "yield", title: "Where the yield comes from", md: yieldDoc },
  { slug: "fees", title: "Fees", md: fees },
  { slug: "risks", title: "Risks & trust", md: risks },
  { slug: "architecture", title: "Architecture", md: arch },
];

export default function Docs() {
  const { "*": slug = "" } = useParams();
  const page = PAGES.find((p) => p.slug === slug) ?? PAGES[0];
  // Docs are our own markdown from the repo, bundled at build time.
  const html = marked.parse(page.md.replace("(#yield)", "(/docs/yield)"), { async: false }) as string;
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
          "flex items-baseline gap-2 rounded-md text-sm transition-colors",
          compact ? "shrink-0 border px-3 py-1.5" : "px-2 py-1.5",
          isActive ? "bg-signal font-medium text-signal-foreground" : "text-muted-foreground hover:text-foreground",
        )
      }
    >
      {p.title}
    </NavLink>
  );

  return (
    <div className="min-h-dvh bg-background">
      <SiteHeader />
      <div className="mx-auto grid max-w-6xl grid-cols-1 gap-8 px-4 py-6 sm:px-6 sm:py-10 lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-12">
        <aside className="min-w-0 lg:sticky lg:top-24 lg:self-start">
          <nav className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4 lg:hidden">{PAGES.map((p) => link(p, true))}</nav>
          <nav className="hidden gap-0.5 lg:grid">{PAGES.map((p) => link(p))}</nav>
        </aside>
        <article
          className="prose min-w-0 max-w-[72ch] break-words prose-headings:[font-family:var(--display-family)] prose-headings:[font-stretch:var(--display-stretch)] prose-headings:[font-variation-settings:var(--display-variation)] prose-headings:font-semibold prose-headings:tracking-tight prose-h1:text-4xl prose-a:decoration-signal prose-a:decoration-2 prose-a:underline-offset-4 prose-code:before:content-none prose-code:after:content-none prose-pre:overflow-x-auto prose-table:block prose-table:overflow-x-auto sm:prose-table:table "
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </div>
    </div>
  );
}
