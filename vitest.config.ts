import { defineConfig } from "vitest/config";

// Root vitest config. Each package runs its own `vitest run`; this file documents
// shared defaults. Money/ledger logic is pure and runs against in-memory fakes,
// so no real DB or network is ever required (ARCHITECTURE.md test contract).
export default defineConfig({
  test: {
    globals: false,
    environment: "node",
    include: ["**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", "**/.next/**"],
  },
});
