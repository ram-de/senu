import { describe, expect, it } from "vitest";
import { createPanelExportRepo } from "../src/repos/panelExportRepo.js";
import type { SenuDatabase } from "../src/client.js";

/**
 * PII MINIMIZATION (A7) is the privacy-critical property of the panel-export read:
 * `listRawPanelRows` must SELECT only bucketable demographics + behavioural/quality
 * signals, and NEVER the raw PII columns (`phone_hash`, `upi_vpa_hash`,
 * `alert_phone_e164_enc`, the raw `college` name, payout tokens, `raw_payload`,
 * `device_fingerprint`). This test exercises the REAL repo against a fake `db` that
 * records the SELECT projection the repo asks for, then asserts that set — so a
 * future edit that adds a PII column to the SELECT fails here.
 *
 * (The end-to-end feeder dry run — packages/core/test/feederPipeline.test.ts —
 * proves the export TRANSFORM on rows that mirror this read; this test proves the
 * read itself pulls nothing it shouldn't.)
 */

/** The exact, minimized column set `listRawPanelRows` is allowed to project. */
const ALLOWED_COLUMNS = [
  "participantId", // carried ONLY to derive the pseudonym, then dropped by the transform
  "studyId",
  "attemptId",
  "collegeType",
  "region",
  "arm",
  "attentionPass",
  "durationS",
  "verifiedAt",
].sort();

/** PII / secret column aliases that must NEVER appear in the projection. */
const FORBIDDEN = [
  "phoneHash",
  "upiVpaHash",
  "alertPhoneE164Enc",
  "college", // the raw college NAME (collegeType is the allowed bucket)
  "token",
  "rawPayload",
  "deviceFingerprint",
  "ip",
];

/**
 * The underlying DB column name each projected value is allowed to map to. We
 * assert on the real Drizzle column's `.name` (not just the output alias), so a
 * regression that disguises a forbidden source under an allowed alias — e.g.
 * `region: participants.college` or `attemptId: attempts.token` — fails here.
 */
const ALLOWED_DB_COLUMN_NAMES = [
  "participant_id",
  "study_id",
  "attempt_id",
  "college_type",
  "city", // `region` is sourced from participants.city
  "arm",
  "attention_pass",
  "duration_s",
  "verified_at",
].sort();

/** Raw DB column names that must never be SELECTed by the panel read. */
const FORBIDDEN_DB_COLUMN_NAMES = [
  "phone_hash",
  "upi_vpa_hash",
  "alert_phone_e164_enc",
  "college",
  "token",
  "raw_payload",
  "device_fingerprint",
  "ip",
];

/**
 * A fake `db` implementing just the slice of the Drizzle builder the repo uses:
 * `select(projection).from().innerJoin()…​.where()` awaited to rows. It records
 * each projection and returns canned rows per call (1st call = panel rows, 2nd =
 * fraud flags), so we can assert the projected column set.
 */
function fakeDb(panelRows: unknown[], fraudRows: unknown[]) {
  const projections: Record<string, unknown>[] = [];
  let call = 0;

  function thenable(rows: unknown[]) {
    const builder: Record<string, unknown> = {
      from: () => builder,
      innerJoin: () => builder,
      where: () => builder,
      then: (resolve: (v: unknown[]) => unknown, reject?: (e: unknown) => unknown) =>
        Promise.resolve(rows).then(resolve, reject),
    };
    return builder;
  }

  const db = {
    select(projection: Record<string, unknown>) {
      projections.push(projection);
      const rows = call++ === 0 ? panelRows : fraudRows;
      return thenable(rows);
    },
  };

  return { db: db as unknown as SenuDatabase, projections };
}

describe("panelExportRepo.listRawPanelRows — PII minimization (A7)", () => {
  it("projects ONLY the minimized column set — no phone/VPA/enc-phone/token/raw-college", async () => {
    // The fake source rows even CARRY PII fields; the repo must not have asked for
    // them, and they must not survive into the RawPanelRow output.
    const panelSrc = [
      {
        participantId: "participant_1",
        studyId: "study_1",
        attemptId: "attempt_1",
        collegeType: "tier1",
        region: "chennai",
        arm: null,
        attentionPass: true,
        durationS: 52,
        verifiedAt: new Date("2026-06-01T00:00:00Z"),
        // PII that the SELECT must never have requested:
        phoneHash: "HASH_phone_should_not_be_here",
        upiVpaHash: "HASH_vpa_should_not_be_here",
        token: "senu_tok_secret",
      },
    ];
    const fraudSrc = [{ attemptId: "attempt_1", kind: "too_fast" }];

    const { db, projections } = fakeDb(panelSrc, fraudSrc);
    const repo = createPanelExportRepo(db);
    const out = await repo.listRawPanelRows("study_1");

    // (1a) The PANEL projection (first SELECT) exposes EXACTLY the minimized alias
    //      set — no forbidden alias.
    expect(projections.length).toBeGreaterThanOrEqual(1);
    expect(Object.keys(projections[0]!).sort()).toEqual(ALLOWED_COLUMNS);
    for (const forbidden of FORBIDDEN) {
      expect(Object.keys(projections[0]!)).not.toContain(forbidden);
    }
    // (1b) ...AND each projected value maps to an allowed SOURCE column — checking
    //      the real Drizzle column `.name`, so an alias-disguised forbidden source
    //      (region: participants.college, attemptId: attempts.token) can't slip by.
    const sourceNames = Object.values(projections[0]!).map(
      (col) => (col as { name?: string }).name,
    );
    expect(sourceNames.filter(Boolean).sort()).toEqual(ALLOWED_DB_COLUMN_NAMES);
    for (const name of sourceNames) {
      expect(FORBIDDEN_DB_COLUMN_NAMES).not.toContain(name);
    }
    // The fraud projection (second SELECT) pulls only the attempt id + kind —
    // checked by alias AND underlying column name (no forbidden raw source).
    expect(Object.keys(projections[1]!).sort()).toEqual(["attemptId", "kind"].sort());
    const fraudSourceNames = Object.values(projections[1]!).map(
      (col) => (col as { name?: string }).name,
    );
    expect(fraudSourceNames.filter(Boolean).sort()).toEqual(["attempt_id", "kind"].sort());
    for (const name of fraudSourceNames) {
      expect(FORBIDDEN_DB_COLUMN_NAMES).not.toContain(name);
    }

    // (2) The mapped RawPanelRow carries no PII keys, and folds in fraud signal.
    const row = out[0]!;
    for (const forbidden of FORBIDDEN) {
      expect(row).not.toHaveProperty(forbidden);
    }
    expect(row.participantId).toBe("participant_1");
    expect(row.collegeType).toBe("tier1");
    expect(row.region).toBe("chennai");
    expect(row.ageYears).toBeNull(); // no age column in the Phase-1 schema
    expect(row.tooFast).toBe(true); // a `too_fast` fraud flag → the quality signal
    expect(row.fraudKinds).toContain("too_fast");
  });
});
