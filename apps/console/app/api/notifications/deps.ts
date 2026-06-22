import {
  resolvePiiKey,
  selectNotificationProvider,
  type DrainDeps,
} from "@senu/core";
import {
  createDb,
  createNotificationStore,
  getStudyTitle,
  type SenuDatabase,
} from "@senu/db";

/**
 * Wiring for the WhatsApp "new study" alert drain (build #8). The notification
 * provider is env-selected (`selectNotificationProvider`): the live WhatsApp
 * client when its creds are present, else the dev (no-network) provider. The PII
 * encryption key is resolved from `SENU_PII_ENC_KEY` (HARD-FAILS unless 32 bytes)
 * — the drain decrypts the contactable phone at send time. The decrypted number
 * is never logged.
 */

let cachedDb: SenuDatabase | null = null;
function getDb(): SenuDatabase {
  if (cachedDb) return cachedDb;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  cachedDb = createDb(url);
  return cachedDb;
}

export function buildDrainDeps(): DrainDeps {
  const db = getDb();
  return {
    store: createNotificationStore(db),
    provider: selectNotificationProvider(),
    key: resolvePiiKey(process.env),
    getStudyTitle: (studyId: string) => getStudyTitle(db, studyId),
  };
}
