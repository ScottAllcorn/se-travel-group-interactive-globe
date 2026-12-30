import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteStaticCopy } from "./scripts/vite-copy-geo.mjs";

export default defineConfig({
  plugins: [react(), viteStaticCopy()],
  publicDir: "public",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        globe: "globe.html",
        admin: "admin.html",
      },
    },
  },
});
