import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";
import { visualizer } from "rollup-plugin-visualizer";

// Opt-in (ANALYZE_BUNDLE=true npm run build) rather than always-on — a
// dev-only reporting tool, not something that should affect every regular
// build. Writes dist/bundle-stats.html, a treemap of every chunk's real
// gzip/brotli size, for reviewing route-level code-splitting and confirming
// heavy libraries (KaTeX, Mermaid, Chart.js) land in their own lazy chunks
// rather than the main app-shell bundle.
const analyzeBundle = process.env.ANALYZE_BUNDLE === "true";

export default defineConfig({
  plugins: [
    vue(),
    tailwindcss(),
    ...(analyzeBundle ? [visualizer({ filename: "dist/bundle-stats.html", gzipSize: true, brotliSize: true, template: "treemap" })] : []),
  ],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
      "/uploads": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
    },
  },
});
