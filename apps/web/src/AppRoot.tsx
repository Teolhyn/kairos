import { Link, NavLink, Navigate, Route, Routes } from "react-router-dom";
import { Account } from "./components/Account";
import { Toasts } from "./components/Toasts";
import { deployment } from "./lib/deployment";
import { px } from "./lib/format";
import { StoreProvider, useStore } from "./lib/store";
import Directional from "./pages/Directional";
import Portfolio from "./pages/Portfolio";
import Trade from "./pages/Trade";
import Vaults from "./pages/Vaults";
import "./styles/app.css";

function Shell() {
  const { snapshot } = useStore();
  return (
    <div className="app">
      <header className="a-top">
        <Link to="/" className="wordmark">
          <span className="glyph" aria-hidden>
            <svg viewBox="0 0 20 20">
              <path d="M1 15 H9 L19 3" />
            </svg>
          </span>
          Kairos
        </Link>
        <nav className="a-nav">
          <NavLink to="/app/trade">Trade</NavLink>
          <NavLink to="/app/directional">Directional</NavLink>
          <NavLink to="/app/vaults">Vaults</NavLink>
          <NavLink to="/app/portfolio">Portfolio</NavLink>
          <NavLink to="/docs">Docs</NavLink>
        </nav>
        <div className="a-spots">
          {deployment.underlyings.map((u) => (
            <span key={u}>
              {u} <b>{snapshot ? px(snapshot.spots[u]) : "—"}</b>
            </span>
          ))}
        </div>
        <Account />
      </header>
      <main className="a-main">
        <Routes>
          <Route path="trade" element={<Trade />} />
          <Route path="directional" element={<Directional />} />
          <Route path="vaults" element={<Vaults />} />
          <Route path="portfolio" element={<Portfolio />} />
          <Route path="*" element={<Navigate to="trade" replace />} />
        </Routes>
      </main>
      <Toasts />
    </div>
  );
}

export default function AppRoot() {
  return (
    <StoreProvider>
      <Shell />
    </StoreProvider>
  );
}
