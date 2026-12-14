import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  define: { global: "globalThis" },
  server: {
    port: 5173,
    // docs/*.md and deployments/*.json live at the repo root.
    fs: { allow: ["../.."] },
  },
});
