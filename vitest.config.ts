import { defineConfig } from "vitest/config";
import path from "node:path";

// Dedicated Vitest config (separate from vite.config.ts, which mounts the
// Nitro dev server). The unit suite only exercises pure logic, so it runs in a
// plain Node environment with the same "@" alias as the app.
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
