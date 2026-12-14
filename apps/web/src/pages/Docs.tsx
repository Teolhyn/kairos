import { marked } from "marked";
import { Link, NavLink, useParams } from "react-router-dom";
import arch from "../../../../docs/ARCHITECTURE.md?raw";
import fees from "../../../../docs/FEES.md?raw";
import how from "../../../../docs/HOW-IT-WORKS.md?raw";
import risks from "../../../../docs/RISKS.md?raw";
import yieldDoc from "../../../../docs/YIELD.md?raw";
import "../styles/landing.css";
import "../styles/docs.css";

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
  // Docs are our own markdown, rendered at build time from the repo.
  const html = marked.parse(page.md.replace("(#yield)", "(/docs/yield)"), { async: false }) as string;
  return (
    <div className="landing docs">
      <header className="l-top">
        <Link to="/" className="wordmark">
          <span className="glyph" aria-hidden>
            <svg viewBox="0 0 20 20">
              <path d="M1 15 H9 L19 3" />
            </svg>
          </span>
          Kairos
        </Link>
        <nav className="l-nav">
          <Link to="/">Home</Link>
          <Link to="/docs">Docs</Link>
        </nav>
        <Link to="/app/trade" className="btn ink">
          Launch app
        </Link>
      </header>
      <div className="docs-grid">
        <aside>
          <p className="eyebrow mono">Documentation</p>
          <nav>
            {PAGES.map((p, i) => (
              <NavLink key={p.slug} to={`/docs${p.slug ? `/${p.slug}` : ""}`} end>
                <span className="mono">{String(i + 1).padStart(2, "0")}</span> {p.title}
              </NavLink>
            ))}
          </nav>
        </aside>
        <article className="prose" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    </div>
  );
}
