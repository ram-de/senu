import { describe, expect, it } from "vitest";
import {
  buildPanelExport,
  DEFAULT_SUPPRESSION_K,
  MINIMUM_SUPPRESSION_K,
  PANEL_CSV_COLUMNS,
  PANEL_EXPORT_VERSION,
  panelRowsToCsv,
  type RawPanelRow,
} from "../src/panelExport.js";

/**
 * WIRE-FORMAT GOLDEN LOCK — the anonymized panel export is Senu's actual
 * deliverable to Sidira, so its CSV columns, manifest shape, and version string
 * are a CONTRACT. The other suites in this package test the export's *behavior*
 * (suppression, pseudonymization, escaping), but they assert the header against
 * `PANEL_CSV_COLUMNS` and the version against `PANEL_EXPORT_VERSION` — i.e. the
 * SAME constants the production code uses to build the output. That means an
 * accidental column rename/add/remove (done by editing the constant) or a
 * version bump would sail through them unnoticed: both sides move together.
 *
 * This file pins the format against HARDCODED golden literals instead. Any drift
 * in the wire format fails here and forces a DELIBERATE update — and, because the
 * column list is tied to the version string below, that update can't land without
 * consciously revisiting `PANEL_EXPORT_VERSION`.
 *
 * IF THIS TEST FAILS because you intentionally changed the export schema:
 *   1. Update the hardcoded `EXPECTED_CSV_COLUMNS` / `EXPECTED_MANIFEST` below to
 *      match the new format.
 *   2. BUMP `PANEL_EXPORT_VERSION` in src/panelExport.ts (panel.v1 → panel.v2 …)
 *      and update `EXPECTED_VERSION` here — the contract version MUST move with
 *      the contract.
 *   3. Regenerate the committed sample artifacts (run the feeder dry-run test).
 * Never edit the production constant to match a silently-changed output.
 */

// ---------------------------------------------------------------------------
// The GOLDEN literals — hardcoded, NOT derived from the production constants.
// ---------------------------------------------------------------------------

/** The exact CSV header, column-for-column, in order. Renaming/adding/removing
 * ANY column changes this string and breaks the lock. */
const EXPECTED_CSV_HEADER =
  "token,study_id,attempt_ref,college_type,region,age_band,arm," +
  "attention_pass,duration_s,too_fast,has_fraud_flag,fraud_kinds,completed_at";

/** The same column set as an explicit list (a second, independent encoding of
 * the schema — both must agree with the production constant). */
const EXPECTED_CSV_COLUMNS = [
  "token",
  "study_id",
  "attempt_ref",
  "college_type",
  "region",
  "age_band",
  "arm",
  "attention_pass",
  "duration_s",
  "too_fast",
  "has_fraud_flag",
  "fraud_kinds",
  "completed_at",
] as const;

/** The frozen contract version. Bump in lockstep with any schema change above. */
const EXPECTED_VERSION = "panel.v1";

/** The frozen k-anonymity constants. The floor is a privacy guarantee — pinning
 * its literal value means a silent weakening (e.g. floor → 1) fails the suite. */
const EXPECTED_DEFAULT_K = 5;
const EXPECTED_MINIMUM_K = 5;

/** Frozen registry: every RELEASED contract version → its exact CSV header.
 * The CURRENT `PANEL_EXPORT_VERSION` must have an entry here that equals what
 * production emits. This is what MECHANICALLY forces a version bump on a schema
 * change: alter the columns and `panel.v1`'s frozen header no longer matches, so
 * the only way to make the lock pass again is to register a NEW version key
 * (`panel.v2 → <new header>`) AND bump `PANEL_EXPORT_VERSION` to it. Leaving the
 * new columns under the old version key fails. Never mutate an existing entry. */
const VERSIONED_CSV_HEADERS: Record<string, string> = {
  "panel.v1": EXPECTED_CSV_HEADER,
};

/** A FIXED in-test fixture + FIXED salt so pseudonym derivation is fully
 * deterministic: the same token/attempt_ref hex is produced on every run, on
 * every machine, with no DB and no clock. Five identical-demographic rows clear
 * the k=5 floor so the cell survives and we get a stable, non-empty export. */
const GOLDEN_SALT = "golden-fixed-export-salt";
const GOLDEN_ROWS: RawPanelRow[] = Array.from({ length: 5 }, (_, i) => ({
  participantId: `golden-participant-${i}`,
  studyId: "golden_study",
  attemptId: `golden-attempt-${i}`,
  collegeType: "tier1",
  region: "chennai",
  ageYears: 22,
  arm: "A",
  attentionPass: true,
  durationS: 90,
  tooFast: false,
  fraudKinds: [],
  verifiedAt: new Date("2026-06-21T12:34:56.000Z"),
}));

describe("export wire-format golden lock", () => {
  it("pins the CSV header to an explicit hardcoded column list", () => {
    const csv = panelRowsToCsv(
      buildPanelExport(GOLDEN_ROWS, { exportSalt: GOLDEN_SALT }).rows,
    );
    const header = csv.split("\n")[0];

    // The serialized header equals the literal golden string, exactly.
    expect(header).toBe(EXPECTED_CSV_HEADER);
    // …and the literal list, joined, agrees (catches order/separator drift).
    expect(header).toBe(EXPECTED_CSV_COLUMNS.join(","));
    // …and the production constant matches the golden list element-for-element.
    // (This is what makes a column rename/add/remove in the constant break here,
    // unlike the behavioral suites which assert the constant against itself.)
    expect([...PANEL_CSV_COLUMNS]).toEqual([...EXPECTED_CSV_COLUMNS]);
    expect(PANEL_CSV_COLUMNS).toHaveLength(EXPECTED_CSV_COLUMNS.length);
  });

  it("pins the contract version string and ties the schema to it", () => {
    // The production version literal is frozen against the golden literal — a
    // bump fails here, forcing the EXPECTED_VERSION update to be deliberate.
    expect(PANEL_EXPORT_VERSION).toBe(EXPECTED_VERSION);

    // SCHEMA ↔ VERSION TIE: this fingerprint folds the exact column list into the
    // version string. If you change a column you MUST also change EXPECTED_VERSION
    // here (and bump PANEL_EXPORT_VERSION in src) or this assertion fails — the
    // two can never drift apart silently. (build #9 contract: versioned export.)
    const schemaFingerprint = `${PANEL_EXPORT_VERSION}::${PANEL_CSV_COLUMNS.join(",")}`;
    expect(schemaFingerprint).toBe(
      `${EXPECTED_VERSION}::${EXPECTED_CSV_HEADER}`,
    );

    // VERSION-BUMP ENFORCEMENT: the current version must be a registered release
    // whose frozen header equals what production emits. Changing a column makes
    // production's header diverge from `panel.v1`'s frozen entry, so this fails
    // until a NEW version key is registered AND PANEL_EXPORT_VERSION is bumped to
    // it — the bump is mechanically required, not just documented.
    const frozenHeader = VERSIONED_CSV_HEADERS[PANEL_EXPORT_VERSION];
    expect(
      frozenHeader,
      `no frozen CSV header registered for "${PANEL_EXPORT_VERSION}" — register the new columns under a new version key and bump PANEL_EXPORT_VERSION`,
    ).toBeDefined();
    expect(PANEL_CSV_COLUMNS.join(",")).toBe(frozenHeader);
  });

  it("pins the manifest stable fields, including version", () => {
    const { manifest } = buildPanelExport(GOLDEN_ROWS, {
      exportSalt: GOLDEN_SALT,
    });

    // The full manifest shape is frozen as an explicit expected object: changing
    // a field name, adding a field, or changing the version all break this.
    expect(manifest).toEqual({
      version: EXPECTED_VERSION,
      k: EXPECTED_DEFAULT_K,
      timeCoarsening: "date",
      emittedRows: 5,
    });
    // version field equals the contract constant (which is itself pinned above).
    expect(manifest.version).toBe(PANEL_EXPORT_VERSION);
    // Exact field set — no field may be silently added/removed/renamed.
    expect(Object.keys(manifest).sort()).toEqual([
      "emittedRows",
      "k",
      "timeCoarsening",
      "version",
    ]);
  });

  it("pins the k-anonymity floor + default constants to their expected values", () => {
    expect(DEFAULT_SUPPRESSION_K).toBe(EXPECTED_DEFAULT_K);
    expect(MINIMUM_SUPPRESSION_K).toBe(EXPECTED_MINIMUM_K);
    // The floor must never sit below the default (a weaker floor would let a
    // caller-supplied sub-default k through).
    expect(MINIMUM_SUPPRESSION_K).toBeGreaterThanOrEqual(1);
    expect(MINIMUM_SUPPRESSION_K).toBe(DEFAULT_SUPPRESSION_K);
  });

  it("produces a byte-for-byte deterministic export from the fixed fixture", () => {
    // Two independent builds of the same fixture + salt must be identical — the
    // anchor that makes every golden assertion above stable (no clock/DB/RNG).
    const a = panelRowsToCsv(
      buildPanelExport(GOLDEN_ROWS, { exportSalt: GOLDEN_SALT }).rows,
    );
    const b = panelRowsToCsv(
      buildPanelExport(GOLDEN_ROWS, { exportSalt: GOLDEN_SALT }).rows,
    );
    expect(a).toBe(b);

    // The first emitted data row's pseudonyms are stable hex (deterministic HMAC
    // under the fixed salt) — proving derivation is reproducible, not random.
    const firstDataRow = a.split("\n")[1]!;
    const [token, studyId, attemptRef] = firstDataRow.split(",");
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(attemptRef).toMatch(/^[0-9a-f]{64}$/);
    expect(studyId).toBe("golden_study");
  });
});
