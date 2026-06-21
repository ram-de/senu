import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Console tests: API-handler + auth-policy unit tests (node-style) and
// component render-smoke tests (jsdom). Domain logic lives in @senu/core and is
// tested there with in-memory fakes — no DB, no network here either.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    include: ["app/**/*.test.ts", "lib/**/*.test.ts", "test/**/*.test.{ts,tsx}"],
    exclude: ["node_modules/**", ".next/**"],
  },
});
