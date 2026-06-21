import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// Component smoke tests run under jsdom; domain logic lives in @senu/core and is
// tested there with in-memory fakes (no DB, no network).
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    include: ["**/*.test.ts", "**/*.test.tsx"],
    exclude: ["node_modules/**", ".next/**"],
  },
});
