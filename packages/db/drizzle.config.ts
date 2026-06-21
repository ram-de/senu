import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/schema.ts",
  out: "./migrations",
  dialect: "postgresql",
  dbCredentials: {
    // Supabase-compatible Postgres connection string, supplied at deploy time.
    url: process.env.DATABASE_URL ?? "postgres://localhost:5432/senu",
  },
});
