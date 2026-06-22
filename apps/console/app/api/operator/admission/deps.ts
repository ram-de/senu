import type { AdminAdmissionDeps } from "@senu/core";
import { createAdminAdmissionStore, createDb, type SenuDatabase } from "@senu/db";

/**
 * Wiring for the operator admission actions (issue #42): the AdminAdmissionStore
 * (settings + waitlist + promotion). Runs on Node (needs pg). Mirrors the
 * bonus-action deps factory.
 */

let cachedDb: SenuDatabase | null = null;
function getDb(): SenuDatabase {
  if (cachedDb) return cachedDb;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  cachedDb = createDb(url);
  return cachedDb;
}

export function buildAdminAdmissionDeps(): AdminAdmissionDeps {
  return { store: createAdminAdmissionStore(getDb()) };
}
