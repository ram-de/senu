import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Component smoke tests run under jsdom; domain logic lives in @senu/core and is
// tested there with in-memory fakes (no DB, no network).
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // `server-only` is a Next build-time marker with no test resolution; stub it
      // so tests can import server modules (e.g. lib/stores) directly.
      "server-only": fileURLToPath(
        new URL("./test/stubs/server-only.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    include: ["**/*.test.ts", "**/*.test.tsx"],
    exclude: ["node_modules/**", ".next/**"],
  },
});
