import "server-only";
import type { AdminAdmissionStore, QualityStore } from "@senu/core";
import {
  createAdminAdmissionStore,
  createDb,
  createOperatorRepo,
  createPanelExportRepo,
  createQualityStore,
  createStudySpecRepo,
  type OperatorRepo,
  type PanelExportRepo,
  type StudySpecRepo,
} from "@senu/db";

/**
 * Storage wiring for the operator console read pages (build #5). Unlike the
 * participant PWA, the console has no in-memory fallback: every operator page
 * reads real studies / payouts / completions / fraud / ledger rows, so a missing
 * DATABASE_URL is a hard error (the console is an internal tool run against the
 * real database, never a no-DB demo).
 */

let _db: ReturnType<typeof createDb> | null = null;
function db() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set (the operator console needs the DB)");
  }
  if (!_db) _db = createDb(url);
  return _db;
}

export function operatorRepo(): OperatorRepo {
  return createOperatorRepo(db());
}

export function panelExportRepo(): PanelExportRepo {
  return createPanelExportRepo(db());
}

/** Study Studio (epic #87, build 5/5): the launch-persistence repo (study_specs). */
export function studySpecRepo(): StudySpecRepo {
  return createStudySpecRepo(db());
}

/** Issue #42: the operator admission store (settings + waitlist + promotion). */
export function adminAdmissionStore(): AdminAdmissionStore {
  return createAdminAdmissionStore(db());
}

/** Issue #115: the respondent-quality store. The studio launch persists a study's
 * quality-as-eligibility minimums through `upsertTargetingSpec`; the §8 v0 task-list
 * filter (in the PWA) reads them to gate who is eligible to take the study. */
export function qualityStore(): QualityStore {
  return createQualityStore(db());
}

export function hasDatabase(): boolean {
  return Boolean(process.env.DATABASE_URL);
}
