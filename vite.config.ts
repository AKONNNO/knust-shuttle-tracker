import { defineConfig, type Plugin } from "vite";
import dyadComponentTagger from "@dyad-sh/react-vite-component-tagger";
import react from "@vitejs/plugin-react";
import path from "path";
import { nitro } from "nitro/vite";

// Auth email links (password reset, sign-up confirmation) must point at the
// stable production site, not whichever deployment/session sent them. Vercel
// exposes the project's production domain to builds, so bake it in as
// VITE_SITE_URL unless it was set explicitly (Vercel env vars or `.env`).
if (!process.env.VITE_SITE_URL && process.env.VERCEL_PROJECT_PRODUCTION_URL) {
  process.env.VITE_SITE_URL = `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
}

// The Dyad tagger adds `data-dyad-id`/`data-dyad-name` props to every JSX
// element. react-three-fiber interprets hyphenated props as "pierced props"
// (`data-dyad-name` -> instance.data.dyad.name) and crashes on them, so the
// tagger must skip the 3D scene files. Keep new R3F scene code inside
// src/components/three/ so it stays excluded.
function dyadTaggerSkipR3F(): Plugin {
  const tagger = dyadComponentTagger();
  const originalTransform =
    typeof tagger.transform === "function" ? tagger.transform : undefined;

  return {
    ...tagger,
    async transform(code, id) {
      if (id.replace(/\\/g, "/").includes("/src/components/three/")) {
        return null;
      }
      return originalTransform?.call(this, code, id);
    },
  };
}

export default defineConfig(() => ({
  server: {
    host: "0.0.0.0",
    port: 8080,
  },
  worker: {
    format: "es",
  },
  optimizeDeps: {
    exclude: ["maplibre-gl"],
  },
  plugins: [dyadTaggerSkipR3F(), react(), nitro()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}));
