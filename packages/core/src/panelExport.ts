import { createHmac } from "node:crypto";

/**
 * Panel-layer export (build #9) — PURE, IO-free transform.
 *
 * Turns raw per-completion rows (gathered by `packages/db`) into an anonymized
 * PANEL dataset for hand-off to Sidira's simulation engine: one row per completed
 * participant-task, identity stripped, demographics bucketed, small cells
 * suppressed. ALL the DPDP / ARCHITECTURE.md A7 hard requirements live here so
 * they are unit-testable with no DB and no network:
 *
 *   • NO raw PII ever crosses this boundary. The input shape (`RawPanelRow`)
 *     deliberately carries NO phone, phone_hash, VPA, college free-text, IP, or
 *     name — only a participant id (used solely to derive the pseudonym, then
 *     dropped) plus already-bucketable demographics. The OUTPUT row type has no
 *     field that can hold raw PII.
 *   • PSEUDONYM (A7 "salted-hash join token"): a deterministic, NON-reversible
 *     HMAC-SHA256 of the participant id under a PER-EXPORT salt, domain-separated
 *     so it can never equal a hash minted elsewhere (e.g. the phone/VPA hashes).
 *   • AGE → bands; raw age / DOB never emitted.
 *   • TIMESTAMP coarsened to date or ISO-week (never millisecond).
 *   • SMALL-CELL SUPPRESSION (k-anonymity): any demographic quasi-identifier
 *     combination with FEWER than `k` members is dropped, so no row is unique
 *     enough to re-identify. Default k = 5 (`DEFAULT_SUPPRESSION_K`).
 *
 * The transform is a single function `buildPanelExport(rows, options)`; the CSV
 * serializer (`panelRowsToCsv`) and JSON shape are here too. None of it does IO.
 */

// ---------------------------------------------------------------------------
// Constants — the suppression threshold is the crux correctness property.
// ---------------------------------------------------------------------------

/**
 * k-ANONYMITY THRESHOLD. The minimum number of participant-task rows that must
 * share a demographic quasi-identifier combination for those rows to survive the
 * export. Any combination with `< k` members is SUPPRESSED (its rows dropped).
 *
 * WHY k = 5: 5 is the long-standing statistical-disclosure-control default
 * (the "rule of 5" used by census / health micro-data agencies and adopted by
 * Google/Apple-style k-anonymity guidance). It is the smallest k that defensibly
 * prevents singling-out: with ≥5 indistinguishable people behind every released
 * demographic profile, no single participant can be re-identified from the
 * (token, college_type, region, age_band) tuple even by someone who knows a
 * participant's demographics. It is named + configurable so a data agreement
 * that demands a stricter k (e.g. 10) can raise it without touching the logic.
 *
 * The quasi-identifier (QI) set we group on is exactly the demographic columns
 * we emit: { college_type, region, age_band }. The pseudonymous token, arm, and
 * quality signals are NOT quasi-identifiers for this purpose — the token is
 * random-looking and per-export, and arm/quality are behavioral, not identifying
 * demographics — so they do not enter the cell key. (If a future export adds a
 * new demographic column, add it to `quasiIdentifierKey` so it is k-protected.)
 */
export const DEFAULT_SUPPRESSION_K = 5;

/**
 * The HARD FLOOR for k. `buildPanelExport` clamps the effective k UP to this no
 * matter what the caller passes, so the k-anonymity guarantee can NEVER be
 * weakened from outside (e.g. a `?k=1` query param). A caller may only RAISE k
 * above the floor (a stricter data agreement); it can never lower it. (build #9
 * codex CRITICAL — suppression must be structural, not caller-controlled.)
 */
export const MINIMUM_SUPPRESSION_K = 5;

/** The domain separator for the export pseudonym. Distinct from `hashPii`
 * (`<salt>:<value>` SHA-256) so a panel token can NEVER collide with — or be
 * joined back to — a phone/VPA hash. The export salt is also independent of the
 * PII hashing salt. */
const PSEUDONYM_DOMAIN = "senu-panel-export:v1";

/** Domain separator for the per-row task reference (the pseudonymized attempt
 * id). Distinct from the participant token domain so the two pseudonym spaces
 * never collide. Like the participant token it is keyed by the PER-EXPORT salt,
 * so a task ref is non-reversible AND non-joinable across export runs — closing
 * the cross-export linkage that a raw attempt_id would allow (build #9 codex
 * HIGH). */
const ATTEMPT_REF_DOMAIN = "senu-panel-attempt:v1";

/** The export contract version, stamped on the manifest (ARCHITECTURE.md #14 —
 * versioned export contract). Bump on any column / rule change. */
export const PANEL_EXPORT_VERSION = "panel.v1";

// ---------------------------------------------------------------------------
// Input — raw per-completion row. NOTE the absence of any PII field by design.
// ---------------------------------------------------------------------------

/**
 * One raw completed participant-task, as gathered by the db repo. This is the
 * ONLY thing that crosses into the transform, and it is minimized: it carries a
 * participant id (consumed to derive the pseudonym, then dropped — never emitted)
 * and ALREADY-BUCKETABLE demographics. It intentionally has NO phone, phoneHash,
 * upiVpaHash, raw college name, IP, name, or device fingerprint — those must
 * never be selected into a panel export (A7). `ageYears` is the only fine-grained
 * field and it is bucketed before emit (never passed through).
 */
export interface RawPanelRow {
  /** Participant UUID — used ONLY to derive the pseudonym; NEVER emitted. */
  participantId: string;
  /** Study / task identifiers (not personal). */
  studyId: string;
  /** The attempt id — a non-PII task identifier (NOT the one-time token, which
   * is a payout secret and is not emitted). */
  attemptId: string;
  /** Bucketable demographic: college TYPE (e.g. "tier1"/"government"), never the
   * raw college name. Null when unknown. */
  collegeType: string | null;
  /** Bucketable demographic: region / state / city bucket. Null when unknown. */
  region: string | null;
  /** Raw age in years, or null. BUCKETED into a band before emit — never passed
   * through raw. */
  ageYears: number | null;
  /** The experimental arm value (null for data-collection studies). */
  arm: string | null;
  /** Quality: embedded attention check passed. */
  attentionPass: boolean;
  /** Quality: time-on-task in seconds. Coarse already (seconds, not ms). */
  durationS: number;
  /** Quality: the runner / verifier flagged this completion as too fast. */
  tooFast: boolean;
  /** Quality: the distinct fraud-flag kinds raised for this attempt (e.g.
   * ["device_dup","velocity"]). Empty when clean. Behavioral signal, not PII. */
  fraudKinds: string[];
  /** Completion timestamp — COARSENED on emit (date or ISO-week), never ms. */
  verifiedAt: Date;
}

// ---------------------------------------------------------------------------
// Output — the anonymized panel row. No field here can hold raw PII.
// ---------------------------------------------------------------------------

export interface PanelRow {
  /** Pseudonymous, non-reversible per-export join token (NOT the participant id,
   * NOT a phone/VPA hash). */
  token: string;
  studyId: string;
  /** A PSEUDONYMIZED per-task reference (HMAC of the attempt id under the per-
   * export salt) — a stable within-export row key that is NON-joinable across
   * exports. NOT the raw attempt id (which would be a cross-export join key). */
  attemptRef: string;
  /** Bucketed demographics (the k-protected quasi-identifiers). */
  collegeType: string;
  region: string;
  ageBand: string;
  arm: string;
  /** Quality signals, for Sidira to filter on. */
  attentionPass: boolean;
  durationS: number;
  tooFast: boolean;
  /** Whether ANY fraud flag was raised. */
  hasFraudFlag: boolean;
  /** The distinct fraud-flag kinds (sorted), joined for CSV. */
  fraudKinds: string[];
  /** Coarsened completion time (date `YYYY-MM-DD` or ISO-week `YYYY-Www`). */
  completedAt: string;
}

export type TimeCoarsening = "date" | "week";

export interface BuildPanelOptions {
  /** PER-EXPORT secret salt for the pseudonym (A7). REQUIRED + must be non-empty
   * so a token is never derivable without it. Use a fresh value per export run
   * (or per study) so tokens cannot be joined across exports. */
  exportSalt: string;
  /** k-anonymity threshold; defaults to `DEFAULT_SUPPRESSION_K` (5). */
  k?: number;
  /** Timestamp coarsening granularity; defaults to "date". */
  timeCoarsening?: TimeCoarsening;
}

export interface PanelExportResult {
  rows: PanelRow[];
  manifest: {
    version: string;
    /** The EFFECTIVE k applied (after the minimum-k floor clamp). */
    k: number;
    timeCoarsening: TimeCoarsening;
    /** The released dataset size (== rows.length) — inherently public (a recipient
     * can just count the rows), so it leaks nothing beyond the data itself. */
    emittedRows: number;
    // NOTE: we deliberately emit NO suppression statistic (count OR band). Because
    // `emittedRows` is public and `suppressed = total − emitted`, ANY statistic
    // derived from the suppressed/total counts — even a coarse band — would let a
    // recipient triangulate a small exact suppressed count, reconstructing the
    // rare-cell structure suppression exists to hide (build #9 codex HIGH). The
    // released rows' own demographic distribution conveys representativeness; the
    // export artifact carries no suppression outcome.
  };
}

// ---------------------------------------------------------------------------
// Bucketing helpers
// ---------------------------------------------------------------------------

/** A stable placeholder for a missing demographic value. It still participates
 * in k-anonymity (an "unknown" group must itself reach k or be suppressed). */
export const UNKNOWN_BUCKET = "unknown";

/**
 * Bucket a raw age into a coarse band. Bands are wide enough that the band alone
 * is weakly identifying, and the "<18" case is folded with the rest under the
 * 18-24 lower edge only if it ever appears (Phase-1 has an 18+ gate, so under-18
 * should never reach here — but we never emit a raw age regardless).
 */
export function ageBand(ageYears: number | null): string {
  if (ageYears === null || !Number.isFinite(ageYears)) return UNKNOWN_BUCKET;
  if (ageYears < 18) return "<18";
  if (ageYears <= 20) return "18-20";
  if (ageYears <= 24) return "21-24";
  if (ageYears <= 29) return "25-29";
  return "30+";
}

/** Coarsen a Date to `YYYY-MM-DD` (UTC) — drops the time-of-day entirely. */
export function coarsenToDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * Coarsen a Date to an ISO-week label `YYYY-Www` (UTC). Uses the ISO-8601 week
 * date rule (week 1 contains the year's first Thursday). Coarser than a date.
 */
export function coarsenToWeek(d: Date): string {
  // Work on a UTC copy at midnight.
  const t = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()),
  );
  // ISO weekday: Mon=1..Sun=7. Shift to the Thursday of this week.
  const day = t.getUTCDay() === 0 ? 7 : t.getUTCDay();
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const isoYear = t.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const week = Math.ceil(
    ((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7,
  );
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}

function coarsenTime(d: Date, mode: TimeCoarsening): string {
  return mode === "week" ? coarsenToWeek(d) : coarsenToDate(d);
}

// ---------------------------------------------------------------------------
// Pseudonymization (A7) — deterministic + non-reversible + domain-separated.
// ---------------------------------------------------------------------------

/**
 * Derive the pseudonymous join token for a participant under an export salt.
 *
 * HMAC-SHA256(key = exportSalt, msg = "senu-panel-export:v1:<participantId>"),
 * hex. Properties (A7):
 *   • DETERMINISTIC within an export — the same participant's two tasks share a
 *     token, so Sidira can group a participant's rows.
 *   • NON-REVERSIBLE — a keyed cryptographic hash; without the (secret, per-
 *     export) salt it cannot be brute-forced back to a UUID, and it is never the
 *     UUID itself.
 *   • DOMAIN-SEPARATED — the `senu-panel-export:v1:` prefix + the HMAC keying
 *     (vs `hashPii`'s plain `<salt>:<value>` SHA-256) guarantee a panel token can
 *     never equal, nor be joined to, a phone/VPA hash already stored elsewhere.
 *   • NON-JOINABLE ACROSS EXPORTS — a fresh `exportSalt` per export yields a
 *     fresh token space, so two exports can't be linked by token.
 */
export function deriveExportToken(
  participantId: string,
  exportSalt: string,
): string {
  return createHmac("sha256", exportSalt)
    .update(`${PSEUDONYM_DOMAIN}:${participantId}`)
    .digest("hex");
}

/**
 * Derive the pseudonymized per-task reference from a raw attempt id under the
 * export salt. Same construction as `deriveExportToken` (keyed HMAC, per-export
 * salt), distinct domain. This replaces emitting the raw attempt id, which would
 * be a stable cross-export join key that defeats the per-run nonce (build #9).
 */
export function deriveAttemptRef(
  attemptId: string,
  exportSalt: string,
): string {
  return createHmac("sha256", exportSalt)
    .update(`${ATTEMPT_REF_DOMAIN}:${attemptId}`)
    .digest("hex");
}

// ---------------------------------------------------------------------------
// The transform
// ---------------------------------------------------------------------------

/** The quasi-identifier key for k-anonymity: the bucketed demographics we emit.
 * Rows sharing this key are indistinguishable in the released demographics. */
function quasiIdentifierKey(r: {
  collegeType: string;
  region: string;
  ageBand: string;
}): string {
  // The values are bucket labels (no delimiter collisions in practice), but we
  // length-prefix to be collision-proof regardless of value contents.
  const parts = [r.collegeType, r.region, r.ageBand];
  return parts.map((p) => `${p.length}:${p}`).join("|");
}

/**
 * Build the anonymized panel export from raw completion rows.
 *
 * Pipeline:
 *   1. Map each raw row → a bucketed/pseudonymized intermediate (age→band,
 *      missing demographics→`unknown`, time coarsened, token derived). The raw
 *      `participantId` and `ageYears` are consumed here and NEVER carried onward.
 *   2. Group by the quasi-identifier (college_type, region, age_band) and count.
 *   3. SUPPRESS any group with `< k` members — drop its rows entirely (a
 *      defensible, simple rule: we drop rather than coarsen-further so we never
 *      emit a row that sits in a sub-k cell). Record the suppressed cells (counts
 *      only, all `< k`) in the manifest for the audit log.
 *   4. Emit the surviving rows in stable input order.
 */
export function buildPanelExport(
  rows: RawPanelRow[],
  options: BuildPanelOptions,
): PanelExportResult {
  const requestedK = options.k ?? DEFAULT_SUPPRESSION_K;
  if (!Number.isInteger(requestedK) || requestedK < 1) {
    throw new Error(
      `buildPanelExport: k must be a positive integer, got ${requestedK}`,
    );
  }
  // Clamp UP to the hard floor: the caller may raise k (stricter), never lower
  // it. This makes the k-anonymity guarantee structural — a `?k=1` can't weaken
  // it (build #9 codex CRITICAL).
  const k = Math.max(MINIMUM_SUPPRESSION_K, requestedK);
  if (!options.exportSalt || options.exportSalt.length === 0) {
    throw new Error(
      "buildPanelExport: a non-empty exportSalt is required (A7 pseudonym)",
    );
  }
  const timeCoarsening = options.timeCoarsening ?? "date";

  // 1. Bucket + pseudonymize. participantId / ageYears stop here.
  const mapped: PanelRow[] = rows.map((r) => {
    const distinctFraud = Array.from(new Set(r.fraudKinds)).sort();
    return {
      token: deriveExportToken(r.participantId, options.exportSalt),
      studyId: r.studyId,
      attemptRef: deriveAttemptRef(r.attemptId, options.exportSalt),
      collegeType: r.collegeType ?? UNKNOWN_BUCKET,
      region: r.region ?? UNKNOWN_BUCKET,
      ageBand: ageBand(r.ageYears),
      arm: r.arm ?? UNKNOWN_BUCKET,
      attentionPass: r.attentionPass,
      durationS: r.durationS,
      tooFast: r.tooFast,
      hasFraudFlag: distinctFraud.length > 0,
      fraudKinds: distinctFraud,
      completedAt: coarsenTime(r.verifiedAt, timeCoarsening),
    };
  });

  // 2. Count DISTINCT PARTICIPANTS per quasi-identifier cell — NOT rows (#121 codex
  //    P1). With repeat participants enabled, one person can contribute several
  //    completions to the same demographic cell; counting rows would let a SINGLE
  //    participant satisfy k on their own, defeating k-anonymity (a cell of "5 rows"
  //    that is really one re-playing person is NOT 5-anonymous). The per-participant
  //    pseudonym (`token`, deterministic within this export) is the distinct-person
  //    key. For a non-repeat export this is identical to the old row count (one row
  //    per participant per study), so the default behaviour is unchanged.
  const cellParticipants = new Map<string, Set<string>>();
  for (const row of mapped) {
    const key = quasiIdentifierKey(row);
    let set = cellParticipants.get(key);
    if (!set) {
      set = new Set<string>();
      cellParticipants.set(key, set);
    }
    set.add(row.token);
  }

  // 3. Suppress cells with fewer than k DISTINCT PARTICIPANTS — drop ALL their rows
  //    (including every repeat row from the survivors' cell-mates). We emit NO count
  //    of what was dropped (the manifest note: it would leak rare-cell structure).
  const emitted: PanelRow[] = [];
  for (const row of mapped) {
    const key = quasiIdentifierKey(row);
    const distinctParticipants = cellParticipants.get(key)?.size ?? 0;
    if (distinctParticipants < k) continue;
    emitted.push(row);
  }

  return {
    rows: emitted,
    manifest: {
      version: PANEL_EXPORT_VERSION,
      k,
      timeCoarsening,
      emittedRows: emitted.length,
    },
  };
}

// ---------------------------------------------------------------------------
// CSV serialization (primary panel hand-off format)
// ---------------------------------------------------------------------------

/** The CSV column order — the stable, versioned export schema. */
export const PANEL_CSV_COLUMNS = [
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

/**
 * CSV field escaping with TWO layers:
 *  1. CSV-FORMULA-INJECTION guard (build #9 codex MEDIUM): a participant-controlled
 *     value (e.g. `region`/city) beginning with `=`, `+`, `-`, `@`, or a leading
 *     tab/CR can be interpreted as a formula by Excel/Sheets. Prefix such values
 *     with a single quote so they render as literal text, never execute.
 *  2. RFC-4180 escaping: quote when the field contains a comma, quote, CR, or LF;
 *     double embedded quotes.
 */
function csvField(value: string): string {
  let v = value;
  if (/^[=+\-@\t\r]/.test(v)) {
    v = `'${v}`;
  }
  if (/[",\r\n]/.test(v)) {
    return `"${v.replace(/"/g, '""')}"`;
  }
  return v;
}

/**
 * Serialize panel rows to a well-formed CSV string with a header row. Booleans
 * become `true`/`false`; the fraud-kind list is `;`-joined inside one field
 * (then CSV-escaped). The output contains ONLY the anonymized columns above —
 * there is no code path that can place a raw PII value in the CSV.
 */
export function panelRowsToCsv(rows: PanelRow[]): string {
  const lines: string[] = [];
  lines.push(PANEL_CSV_COLUMNS.join(","));
  for (const r of rows) {
    const cells = [
      r.token,
      r.studyId,
      r.attemptRef,
      r.collegeType,
      r.region,
      r.ageBand,
      r.arm,
      String(r.attentionPass),
      String(r.durationS),
      String(r.tooFast),
      String(r.hasFraudFlag),
      r.fraudKinds.join(";"),
      r.completedAt,
    ];
    lines.push(cells.map(csvField).join(","));
  }
  // Trailing newline so the file is POSIX-clean.
  return `${lines.join("\n")}\n`;
}
