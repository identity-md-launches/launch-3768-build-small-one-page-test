import { defineConfig } from "vite";

// Relative asset URLs, so the export works at an IPFS gateway subpath or an ENS name.
export default defineConfig({
  base: "./",
  build: { outDir: "dist", emptyOutDir: true, assetsInlineLimit: 0 },
});
