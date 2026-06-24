/**
 * Senu Export Envelope — `senu.export.v1`.
 *
 * The single, VERSIONED, CUSTOMER-AGNOSTIC contract Senu ships behavioral data
 * under (docs/EXPORT_ENVELOPE.md). It wraps the existing anonymized panel export
 * (`buildPanelExport`) and adds a `behavior` block carrying the per-task
 * behavioral signal Sidira needs.
 *
 * THE PRIVACY RULE (A7): `behavior.values` carries ONLY fields a task type has
 * DECLARED in a registered `BehaviorExportSchema`, validated + typed on export.
 * Undeclared payload keys are DROPPED (allowlist, not denylist). Free text is
 * EXCLUDED by default (recorded in `redactions`). This is NOT a `rawPayload`
 * pass-through — the raw jsonb never leaves this module.
 *
 * k-anonymity is NOT re-implemented here: we reuse `buildPanelExport`'s
 * small-cell suppression VERBATIM and attach behavior only to rows that already
 * survived it. Behavioral fields are high-cardinality and are NEVER treated as
 * quasi-identifiers — they are the sensitive attribute a k-anon row protects.
 */

import {
  buildPanelExport,
  deriveAttemptRef,
  type RawPanelRow,
  type BuildPanelOptions,
  type TimeCoarsening,
} from "./panelExport.js";

/** The envelope structure version. Bump ONLY when the envelope shape changes
 * (new top-level block, changed privacy guarantee) — NOT when a task's payload
 * changes (that bumps the per-task behavior schema id instead). */
export const SENU_EXPORT_ENVELOPE_VERSION = "senu.export.v1";

// ---------------------------------------------------------------------------
// Behavior schema — the per-task-type codebook (declared once per task type)
// ---------------------------------------------------------------------------

/** A single declared, exportable behavioral field. Discriminated by `type`; the
 * `source` is a dotted path into the task's raw payload (supports `.length` on
 * arrays). Anything NOT declared here is never emitted. */
export type BehaviorFieldSpec =
  | { name: string; source: string; type: "number" }
  | { name: string; source: string; type: "boolean" }
  /** A controlled (allow-listed) string. `allow` is REQUIRED: an arbitrary
   * string is NEVER exportable as `type: "string"` — a value outside `allow` is
   * dropped (→ redaction). Declare participant free text as `freeText` instead;
   * this closes the bypass where a free-text field mislabeled `string` would
   * leak verbatim (codex P1). */
  | { name: string; source: string; type: "string"; allow: string[] }
  /** An array of allow-listed enum strings; non-allowed elements are dropped. */
  | { name: string; source: string; type: "enumArray"; allow: string[] }
  /** A number coarsened into a bucket label (e.g. "1000-1500") from ascending
   * edges. Never emits the raw number. */
  | { name: string; source: string; type: "numberBucket"; buckets: number[] }
  /** Free text — EXCLUDED by default (A7 §6), recorded in `redactions`. */
  | { name: string; source: string; type: "freeText" };

/** The codebook for one task type: its id (`<task>.v<n>`) + declared fields. */
export interface BehaviorExportSchema {
  /** The schema id carried per row as `behavior.schema`, e.g. "split_the_loot.v1". */
  id: string;
  fields: BehaviorFieldSpec[];
}

export interface BehaviorRedaction {
  field: string;
  /** Why the declared field was withheld. Observability without leaking content. */
  reason: "free_text_excluded" | "invalid_or_missing";
}

export interface BehaviorBlock {
  schema: string;
  /** Declared, validated values only. */
  values: Record<string, number | boolean | string | string[]>;
  /** Declared fields that were withheld (free text, or absent/invalid in payload). */
  redactions: BehaviorRedaction[];
}

// ---------------------------------------------------------------------------
// Registry — code-based for Phase 1, keyed by TASK TYPE (never by customer)
// ---------------------------------------------------------------------------

/**
 * `split_the_loot.v1` — the first task type's codebook.
 *
 * PROVISIONAL source paths: the live Split-the-Loot payload shape
 * (docs/TASK_HOST_INTEGRATION.md shows task payloads like `{ rounds, score }`)
 * must be confirmed against the real completion payload before the console
 * export is wired. The field set + types are the contract; the `source` paths
 * are the only thing that may shift when grounded on live data.
 */
export const SPLIT_THE_LOOT_V1: BehaviorExportSchema = {
  id: "split_the_loot.v1",
  fields: [
    { name: "offerAmount", source: "offer_amount", type: "number" },
    { name: "accepted", source: "accepted", type: "boolean" },
    { name: "roundCount", source: "rounds.length", type: "number" },
    {
      name: "choiceSequence",
      source: "choices",
      type: "enumArray",
      allow: ["fair", "selfish"],
    },
    {
      name: "reactionTimeBucketMs",
      source: "rt_ms",
      type: "numberBucket",
      buckets: [500, 1000, 1500, 2000],
    },
    { name: "openExplanation", source: "explanation", type: "freeText" },
  ],
};

/**
 * `guess_the_price.v1` — the Study Studio "Guess the Price" template's codebook
 * (epic #87). The persona profile is collected BEFORE the A/B trial, so it is
 * measured independent of the manipulation; the trial then emits the binary
 * `bought` outcome under one of two arms (`calm` = no anchor, `urgent` = anchor
 * shown). The export carries the persona profile + `bought` + `arm`; any free
 * text the runner collects is EXCLUDED by default (recorded as a redaction),
 * exactly like Split the Loot.
 *
 * PROVISIONAL source paths: the live Guess-the-Price completion payload shape
 * must be confirmed against the real runner before the console export is wired —
 * the field set + types are the contract; the `source` paths are the only thing
 * that may shift when grounded on live data.
 */
export const GUESS_THE_PRICE_V1: BehaviorExportSchema = {
  id: "guess_the_price.v1",
  fields: [
    // --- pre-trial persona profile (collected BEFORE the A/B trial) ---
    {
      name: "priceSensitivity",
      source: "persona.price_sensitivity",
      type: "string",
      allow: ["low", "medium", "high"],
    },
    {
      name: "categoryFamiliarity",
      source: "persona.category_familiarity",
      type: "string",
      allow: ["unfamiliar", "somewhat", "familiar"],
    },
    {
      name: "bidDirection",
      source: "persona.bid_direction",
      type: "string",
      allow: ["under", "accurate", "over"],
    },
    // --- the A/B trial outcome + assigned arm ---
    { name: "bought", source: "bought", type: "boolean" },
    {
      name: "arm",
      source: "arm",
      type: "string",
      allow: ["calm", "urgent"],
    },
    // Free text the runner may collect — EXCLUDED by default (A7 §6).
    { name: "reasonText", source: "reason", type: "freeText" },
  ],
};

const DEFAULT_REGISTRY: ReadonlyMap<string, BehaviorExportSchema> = new Map([
  [SPLIT_THE_LOOT_V1.id, SPLIT_THE_LOOT_V1],
  [GUESS_THE_PRICE_V1.id, GUESS_THE_PRICE_V1],
]);

/** Look up a registered behavior schema by id. Returns undefined if unknown. */
export function getBehaviorSchema(
  id: string,
  registry: ReadonlyMap<string, BehaviorExportSchema> = DEFAULT_REGISTRY,
): BehaviorExportSchema | undefined {
  return registry.get(id);
}

// ---------------------------------------------------------------------------
// Sanitization — rawPayload → BehaviorBlock (the only place rawPayload is read)
// ---------------------------------------------------------------------------

/** Read a dotted path out of an unknown payload. Supports `.length` on arrays.
 * Returns undefined for any missing/non-traversable step (never throws). */
function getAtPath(payload: unknown, path: string): unknown {
  let cur: unknown = payload;
  for (const part of path.split(".")) {
    if (cur == null) return undefined;
    if (part === "length" && Array.isArray(cur)) {
      cur = cur.length;
      continue;
    }
    if (typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** Coarsen a number into an ascending-edge bucket label: "<500", "500-1000",
 * …, "2000+". Edges are sorted defensively. */
export function bucketLabel(value: number, buckets: number[]): string {
  const edges = [...buckets].sort((a, b) => a - b);
  const first = edges[0];
  if (first === undefined) return String(value);
  if (value < first) return `<${first}`;
  for (let i = 0; i < edges.length - 1; i++) {
    const lo = edges[i];
    const hi = edges[i + 1];
    if (lo !== undefined && hi !== undefined && value < hi) return `${lo}-${hi}`;
  }
  const last = edges[edges.length - 1] ?? first;
  return `${last}+`;
}

/** Coerce one declared field out of the raw value, or undefined if it fails
 * validation (→ recorded as a redaction, never emitted as garbage). */
function coerceField(
  spec: Exclude<BehaviorFieldSpec, { type: "freeText" }>,
  raw: unknown,
): number | boolean | string | string[] | undefined {
  switch (spec.type) {
    case "number":
      return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
    case "boolean":
      return typeof raw === "boolean" ? raw : undefined;
    case "string":
      // `allow` is required — an unlisted string is dropped, so a free-text
      // field can never leak verbatim by being declared as `string`.
      if (typeof raw !== "string") return undefined;
      if (!spec.allow.includes(raw)) return undefined;
      return raw;
    case "enumArray": {
      if (!Array.isArray(raw)) return undefined;
      // Keep only allow-listed string elements; drop the rest (never the row).
      return raw.filter(
        (x): x is string => typeof x === "string" && spec.allow.includes(x),
      );
    }
    case "numberBucket":
      // An empty bucket list would make bucketLabel fall back to the raw number
      // — redact instead, so a misconfigured schema can never emit it (codex P2).
      if (spec.buckets.length === 0) return undefined;
      return typeof raw === "number" && Number.isFinite(raw)
        ? bucketLabel(raw, spec.buckets)
        : undefined;
  }
}

/**
 * Project a task's raw payload onto its declared behavior schema. The ONLY
 * function that reads `rawPayload`. Emits declared+valid fields into `values`;
 * everything else (free text, undeclared keys, absent/invalid fields) is either
 * dropped silently (undeclared) or recorded in `redactions` (declared).
 */
export function sanitizeBehavior(
  rawPayload: unknown,
  schema: BehaviorExportSchema,
): BehaviorBlock {
  const values: BehaviorBlock["values"] = {};
  const redactions: BehaviorRedaction[] = [];
  for (const field of schema.fields) {
    if (field.type === "freeText") {
      redactions.push({ field: field.name, reason: "free_text_excluded" });
      continue;
    }
    const out = coerceField(field, getAtPath(rawPayload, field.source));
    if (out === undefined) {
      redactions.push({ field: field.name, reason: "invalid_or_missing" });
      continue;
    }
    values[field.name] = out;
  }
  return { schema: schema.id, values, redactions };
}

// ---------------------------------------------------------------------------
// The envelope build
// ---------------------------------------------------------------------------

/** A raw export row: the minimized panel row PLUS the raw task payload and the
 * id of the behavior schema to project it through. `rawPayload` stops in this
 * module (consumed by `sanitizeBehavior`, never emitted). */
export interface RawEnvelopeRow extends RawPanelRow {
  /** The registered behavior schema id for this row's task type. */
  behaviorSchemaId: string;
  /** The raw task payload (jsonb). NEVER emitted; only `sanitizeBehavior` reads it. */
  rawPayload: unknown;
}

export interface BuildEnvelopeOptions extends BuildPanelOptions {
  /** Override the behavior-schema registry (tests / future DB-backed registry). */
  registry?: ReadonlyMap<string, BehaviorExportSchema>;
  /** Optional coarsened generation date (`YYYY-MM-DD`) for the meta block. */
  generatedAt?: string;
}

export interface EnvelopeRow {
  subject: { token: string; attemptRef: string };
  study: { studyId: string; arm: string };
  demographics: { collegeType: string; region: string; ageBand: string };
  quality: {
    attentionPass: boolean;
    durationS: number;
    tooFast: boolean;
    hasFraudFlag: boolean;
    fraudKinds: string[];
    completedAt: string;
  };
  behavior: BehaviorBlock;
}

export interface SenuExportEnvelope {
  envelope: typeof SENU_EXPORT_ENVELOPE_VERSION;
  meta: {
    studyId: string | null;
    generatedAt?: string;
    k: number;
    timeCoarsening: TimeCoarsening;
    emittedRows: number;
    privacy: {
      pseudonym: "per_export_hmac_sha256";
      smallCellSuppression: "demographic_qi";
      quasiIdentifiers: ["collegeType", "region", "ageBand"];
      rawPayloadReleased: false;
      freeTextPolicy: "exclude_raw";
    };
  };
  rows: EnvelopeRow[];
}

/**
 * Build the `senu.export.v1` envelope from raw export rows.
 *
 * Pipeline:
 *   1. Sanitize each row's `rawPayload` against its declared behavior schema,
 *      keyed by the pseudonymized `attemptRef` (re-derived under the same salt).
 *   2. Run the EXISTING `buildPanelExport` for bucketing + pseudonymization +
 *      k-anonymity small-cell suppression (security logic reused verbatim).
 *   3. Attach each surviving panel row's behavior by `attemptRef`. Behavior for
 *      suppressed rows is discarded with the row.
 */
export function buildSenuExportEnvelope(
  rows: RawEnvelopeRow[],
  options: BuildEnvelopeOptions,
): SenuExportEnvelope {
  // 1. Sanitize behavior up front, keyed by the same attemptRef the panel emits.
  const behaviorByRef = new Map<string, BehaviorBlock>();
  for (const row of rows) {
    const schema = getBehaviorSchema(row.behaviorSchemaId, options.registry);
    if (!schema) {
      throw new Error(
        `buildSenuExportEnvelope: no registered behavior schema "${row.behaviorSchemaId}"`,
      );
    }
    const ref = deriveAttemptRef(row.attemptId, options.exportSalt);
    behaviorByRef.set(ref, sanitizeBehavior(row.rawPayload, schema));
  }

  // 2. Reuse the panel export verbatim (k-anonymity applied here, not re-coded).
  const panel = buildPanelExport(rows, options);

  // 3. Assemble envelope rows from the SURVIVING panel rows only.
  const envRows: EnvelopeRow[] = panel.rows.map((p) => {
    const behavior = behaviorByRef.get(p.attemptRef);
    if (!behavior) {
      // Invariant: every emitted row was sanitized in step 1 (attemptRef is a
      // per-completion unique key). A miss means a programming error upstream.
      throw new Error(
        "buildSenuExportEnvelope: surviving panel row has no behavior — attemptRef invariant broken",
      );
    }
    return {
      subject: { token: p.token, attemptRef: p.attemptRef },
      study: { studyId: p.studyId, arm: p.arm },
      demographics: {
        collegeType: p.collegeType,
        region: p.region,
        ageBand: p.ageBand,
      },
      quality: {
        attentionPass: p.attentionPass,
        durationS: p.durationS,
        tooFast: p.tooFast,
        hasFraudFlag: p.hasFraudFlag,
        fraudKinds: p.fraudKinds,
        completedAt: p.completedAt,
      },
      behavior,
    };
  });

  // All rows are per-study (the repo reads one study at a time); derive the id.
  const firstRow = rows[0];
  const studyId = firstRow ? firstRow.studyId : null;

  return {
    envelope: SENU_EXPORT_ENVELOPE_VERSION,
    meta: {
      studyId,
      ...(options.generatedAt ? { generatedAt: options.generatedAt } : {}),
      k: panel.manifest.k,
      timeCoarsening: panel.manifest.timeCoarsening,
      emittedRows: panel.manifest.emittedRows,
      privacy: {
        pseudonym: "per_export_hmac_sha256",
        smallCellSuppression: "demographic_qi",
        quasiIdentifiers: ["collegeType", "region", "ageBand"],
        rawPayloadReleased: false,
        freeTextPolicy: "exclude_raw",
      },
    },
    rows: envRows,
  };
}
