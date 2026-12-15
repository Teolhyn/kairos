import { Buffer } from "buffer";
(globalThis as { Buffer?: typeof Buffer }).Buffer ??= Buffer;

import "@fontsource-variable/montserrat";
import "./index.css";

import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Landing } from "./pages/Landing";


// The app pulls in the Stellar SDK and wallet kit; keep the landing page light.
const AppRoot = lazy(() => import("./AppRoot"));
const Docs = lazy(() => import("./pages/Docs"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <Suspense fallback={<div className="p-8 text-sm text-muted-foreground">kairos</div>}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/docs/*" element={<Docs />} />
          <Route path="/app/*" element={<AppRoot />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  </StrictMode>,
);
