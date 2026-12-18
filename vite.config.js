import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      "/audio-video": "http://127.0.0.1:8768",
      // PostHog through our own domain, as functions/ingest does in production.
      "/ingest/static": { target: "https://us-assets.i.posthog.com", changeOrigin: true, rewrite: (p) => p.replace(/^\/ingest/, "") },
      "/ingest": { target: "https://us.i.posthog.com", changeOrigin: true, rewrite: (p) => p.replace(/^\/ingest/, "") },
    },
  },
});
