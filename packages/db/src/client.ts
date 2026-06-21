import { drizzle } from "drizzle-orm/node-postgres";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import * as schema from "./schema.js";

export type SenuDatabase = NodePgDatabase<typeof schema>;

/**
 * Build a Drizzle client over a Supabase-compatible Postgres connection.
 *
 * Accepts either a connection string or an already-constructed `pg` Pool; the
 * caller (an app) owns pool lifecycle. Passes `{ schema }` so relational queries
 * are typed.
 */
export function createDb(client: string | Pool): SenuDatabase {
  if (typeof client === "string") {
    return drizzle(client, { schema });
  }
  return drizzle(client, { schema });
}

export { schema };
