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
import { COUNTER_INTUITION_BATTERY_ITEMS_V1 } from "./templates.js";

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
  /** A controlled array of NON-EMPTY string IDS (e.g. deal-pool ids that identify
   * CHOICES, not participants — they are not quasi-identifiers and carry no PII).
   * Unlike `enumArray` there is no fixed `allow` set (the ids are template-defined,
   * not a closed enum), but it is STILL an allowlist projection, not a passthrough:
   * the field must be DECLARED to emit, only string elements survive (non-strings and
   * empties are dropped, never the row), and free text is NEVER declared this way
   * (declare participant prose as `freeText`).
   *
   * ⚠️ DECLARE THIS ONLY FOR A SOURCE OF PROVEN, SERVER-RESOLVED IDS (codex HIGH).
   * Because there is no `allow` set, an `idArray` cannot tell a real id from an
   * arbitrary participant-supplied string — so it must NEVER point at a field that can
   * hold UNRESOLVED client input (e.g. Beat-the-Clock's `droppedDealIds`, which are
   * raw rejected client strings — those are exported as a COUNT instead). Used for the
   * Beat-the-Clock payout audit's `countedDealIds` (#114), which are proven curated-
   * pool members. */
  | { name: string; source: string; type: "idArray" }
  /** A number coarsened into a bucket label (e.g. "1000-1500") from ascending
   * edges. Never emits the raw number. */
  | { name: string; source: string; type: "numberBucket"; buckets: number[] }
  /** Free text — EXCLUDED by default (A7 §6), recorded in `redactions`. */
  | { name: string; source: string; type: "freeText" };

/**
 * The DUAL-DATA-PRODUCT descriptor (epic #87, build 5/5). A study-studio task
 * measures TWO things Sidira consumes as DISTINCT data products from one completion:
 *
 *   (a) the PERSONA PROFILE — pre-trial covariates measured BEFORE the A/B trial
 *       (so they're independent of the manipulation), for stratification; and
 *   (b) the A/B OUTCOME — the assigned `arm` plus the FROZEN `primaryOutcome` the
 *       study was pre-registered on, rolled up to the template's `metric`.
 *
 * This names which of the schema's declared `fields` belong to which product. The
 * envelope projects the SAME sanitized `behavior.values` into two LABELLED blocks
 * (`personaProfile` / `abOutcome`) so the two products are never conflated. The
 * `metric` is carried VERBATIM — `session_persistence` is NEVER relabeled as
 * `retention` (they are different outcomes; folding them would corrupt the A/B
 * read). A task type without a pre-trial persona (e.g. Split the Loot) omits this.
 */
export interface DataProductMap {
  /** Declared field NAMES that form the pre-trial persona profile (covariates). */
  personaProfile: string[];
  abOutcome: {
    /** The template metric, carried VERBATIM (never session_persistence→retention). */
    metric: string;
    /** The FROZEN primary-outcome field name the study was pre-registered on. */
    primaryOutcome: string;
    /** The declared field that carries the assigned arm. */
    armField: string;
    /**
     * The PRIMARY-OUTCOME SHAPE (Beat the Clock Experiment 2). DEFAULT (absent) =
     * `"binary"`: the primary is a binary conversion outcome (Guess the Price's
     * `bought`, the battery's per-item booleans) and the `ab_outcome` block carries
     * exactly the legacy shape — so this does NOT regress GTP / battery.
     *
     * `"continuous"`: the primary is a CONTINUOUS number (Beat the Clock's
     * `earnedPaise`, scored on the signed MEAN difference). The `ab_outcome` block
     * then ALSO carries a `binaryOutcome` companion (the directional sign-proportion
     * `earnedAboveBar`) named by `binaryOutcomeField`, so a continuous-primary study
     * still exposes a proportion read without losing the continuous primary.
     */
    outcomeType?: "binary" | "continuous";
    /** For a `"continuous"` primary ONLY: the declared field carrying the BINARY
     * sign-companion (Beat the Clock's `earnedAboveBar`). Rides the `ab_outcome` block
     * alongside the continuous primary. Absent for a binary primary. */
    binaryOutcomeField?: string;
    /**
     * BACKWARD-COMPATIBILITY for a `"continuous"` primary (Beat the Clock Experiment 2,
     * codex P1): a row written under the SAME schema id BEFORE the continuous primary
     * existed (an Experiment-1 row carrying only the legacy `converted` field, never
     * `earnedPaise`). When the declared continuous `primaryOutcome` field is ABSENT but
     * this legacy field is PRESENT, the export falls back to the legacy BINARY outcome
     * (and tags the block `outcomeType: "binary"`) instead of silently emitting
     * `outcome: null`. So bumping `v1` to the continuous contract never DROPS a legacy
     * row's conversion outcome — it degrades gracefully to what that row actually has.
     * Absent ⇒ no fallback (the strict path). Ignored for a binary primary.
     *
     * The fallback fires ONLY when `legacyDiscriminatorField` (below) is present and the
     * row's stamped value equals this legacy primary — never on field presence alone. */
    legacyBinaryPrimary?: string;
    /** For a `"continuous"` primary with a `legacyBinaryPrimary` fallback: the field the
     * runtime STAMPS with the spec's frozen primary (`primaryOutcomeField`). The legacy
     * fallback fires iff this stamp equals `legacyBinaryPrimary`, so a true continuous
     * row that lost its primary value is never recast as a legacy conversion (codex P2).
     * Absent ⇒ the fallback never fires (no unambiguous legacy discriminator). */
    legacyDiscriminatorField?: string;
  };
}

/** The codebook for one task type: its id (`<task>.v<n>`) + declared fields. */
export interface BehaviorExportSchema {
  /** The schema id carried per row as `behavior.schema`, e.g. "split_the_loot.v1". */
  id: string;
  fields: BehaviorFieldSpec[];
  /** OPTIONAL dual-data-product split (persona profile vs A/B outcome). When set,
   * each envelope row also carries the two labelled blocks; when absent, only the
   * flat `behavior` block is emitted (the task has no pre-trial persona split). */
  dataProducts?: DataProductMap;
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

/** A scalar a behavior value can hold (the projected data-product value type). */
export type BehaviorValue = number | boolean | string | string[];

/** The PERSONA PROFILE data product (build 5/5): the pre-trial covariates, labelled
 * distinctly from the A/B outcome so Sidira consumes them as a separate product
 * (stratification). Carries only the sanitized values that were present + valid. */
export interface PersonaProfileBlock {
  kind: "persona_profile";
  schema: string;
  values: Record<string, BehaviorValue>;
}

/** The A/B OUTCOME data product (build 5/5): the assigned arm + the FROZEN primary
 * outcome the study was pre-registered on, rolled up to the template `metric`
 * (carried VERBATIM — `session_persistence` is never relabelled `retention`).
 * Labelled distinctly from the persona profile. `arm`/`outcome` are null when the
 * underlying value was absent/invalid (sanitized away). */
export interface AbOutcomeBlock {
  kind: "ab_outcome";
  schema: string;
  /** The template metric, verbatim (e.g. "conversion" / "retention" / "session_persistence"). */
  metric: string;
  /** The frozen primary-outcome field name (provenance for the value). */
  primaryOutcome: string;
  /** The assigned arm (e.g. "calm"/"urgent"), or null if absent/dropped. */
  arm: string | null;
  /** The primary-outcome value, or null if absent/dropped at sanitization. For a
   * `"continuous"` primary (Beat the Clock `earnedPaise`) this is the realized ₹ as a
   * NUMBER; for a `"binary"` primary it is the boolean conversion outcome. */
  outcome: BehaviorValue | null;
  /**
   * The PRIMARY-OUTCOME SHAPE (Beat the Clock Experiment 2). Absent ⇒ `"binary"` (the
   * legacy GTP / battery conversion shape — UNCHANGED). `"continuous"` ⇒ the primary
   * `outcome` is a number scored on the signed MEAN difference, and `binaryOutcome` /
   * `binaryOutcomeField` carry the directional sign-proportion companion.
   */
  outcomeType?: "binary" | "continuous";
  /** For a `"continuous"` primary ONLY: the BINARY directional sign-companion value
   * (Beat the Clock `earnedAboveBar` = `payoutPaise >= BAR`), or null if absent/dropped.
   * Absent (field omitted) for a binary primary, so GTP / battery rows are unchanged. */
  binaryOutcome?: BehaviorValue | null;
  /** For a `"continuous"` primary ONLY: the declared field name the `binaryOutcome`
   * came from (provenance, e.g. `earnedAboveBar`). Absent for a binary primary. */
  binaryOutcomeField?: string;
  /**
   * For a BATTERY item (epic #98): the item's stable id, so a battery completion's
   * many `ab_outcome` blocks are distinguishable. Absent for single-outcome tasks.
   */
  itemId?: string;
  /**
   * For a SCORED BATTERY item (epic #98): the hand-vetted ground-truth direction
   * the literature gives (`treatment_higher` / `control_higher`). Carried VERBATIM
   * so Sidira gets a predicted-vs-measured-vs-truth row per item. Absent (the field
   * is missing) for single-outcome tasks, which carry no per-item ground truth.
   *
   * For a LIVE v2 scored item this is always NON-null (a directionless item is a
   * FORWARD preference item, exported as a `ForwardOutcomeBlock`, never here). But
   * an explicit `null` IS a valid value here for a LEGACY v1 row: the frozen v1
   * catalog has two NOVEL items that were scored A/Bs (real arm) with NO predicted
   * direction. They emit `trueDirection: null` VERBATIM so downstream can tell
   * "known novel / no prior" (null) apart from "not a battery item" (field absent) —
   * the v1 contract carried the null explicitly and must keep doing so (codex P2).
   */
  trueDirection?: "treatment_higher" | "control_higher" | null;
  /**
   * For a BATTERY item (epic #107/#108): the cognitive MECHANISM class the item
   * probes (e.g. `context_comparison`, `framing`, `sunk_cost`). Carried so
   * downstream can group/score by mechanism. Absent for single-outcome tasks.
   */
  mechanism?: string;
  /**
   * For a BATTERY item: which BUCKET it belongs to. An `ab_outcome` block is always
   * `"scored"` (it carries an arm + a non-null trueDirection). FORWARD preference
   * items are NOT `ab_outcome` blocks — they emit `ForwardOutcomeBlock` instead.
   */
  bucket?: "scored";
}

/**
 * A FORWARD preference item's export block (battery v2 — epic #107/#108). A
 * preference item has NO arm and NO hypothesis: it elicits a chosen value, full
 * stop. It must NEVER be exported as an `ab_outcome` (that would let downstream
 * over-read a forward preference as a hypothesis-tested A/B arm). The block carries
 * the chosen value (the boolean outcome the item maps to) and its `mechanism`
 * (always `"preference"`), but NO `arm` and NO `trueDirection`. `bucket` is
 * `"forward"`.
 */
export interface ForwardOutcomeBlock {
  kind: "forward_outcome";
  schema: string;
  /** Always `"forward"` — distinguishes a preference elicitation from a scored A/B. */
  bucket: "forward";
  /** The metric this item's outcome rolls up to (verbatim; e.g. "conversion"). */
  metric: string;
  /** The battery item id. */
  itemId: string;
  /** The mechanism class — always `"preference"` for a forward item. */
  mechanism: string;
  /** The chosen-value outcome (boolean), or null if absent/dropped at sanitization. */
  outcome: BehaviorValue | null;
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
  // DUAL DATA PRODUCTS (build 5/5): the persona profile (pre-trial covariates) and
  // the A/B outcome (`bought` under one of two arms) are two products Sidira reads
  // distinctly. `metric` is carried verbatim — `conversion` here; for a retention
  // template it would be `retention`, for a session template `session_persistence`,
  // and the export NEVER folds one into the other.
  dataProducts: {
    personaProfile: ["priceSensitivity", "categoryFamiliarity", "bidDirection"],
    abOutcome: {
      metric: "conversion",
      primaryOutcome: "bought",
      armField: "arm",
    },
  },
};

/**
 * `beat_the_clock.v1` — the Study Studio "Beat the Clock" template's codebook
 * (epic #114; sidira#484). A single-session timed-deal game: the participant first
 * answers a sealed PERSONA block (collected BEFORE the timed session, so persona is
 * measured INDEPENDENT of the manipulation, §11 firewall), then plays a 2-minute
 * session (#130) under one of two arms (`control` = neutral presentation, `treatment` =
 * one presentation lever set). The PRIMARY OUTCOME is the binary `converted`; the
 * metric is `conversion`.
 *
 * THE PAYOUT FIREWALL HOLDS HERE TOO: the realized ₹ is choice-linked + ARM-INVARIANT
 * (`beatTheClockPayout.ts`) — this schema only READS the payout module's already-
 * computed audit (which deals counted/dropped, the raw-vs-clamped sum, the clamp
 * flags, the counted time, the session duration). NONE of these is an input to the ₹,
 * and this schema NEVER alters the money path; it allowlists what was produced.
 *
 * The allowlist carries EXACTLY: the 3 pre-trial persona covariates; the assigned
 * `arm` (control/treatment, the role-named binding §11); the binary `converted`
 * outcome; and the server-side CHOICE AUDIT (`payout.*`): the COUNTED deal ids, the
 * COUNT of dropped claims, the pre-clamp raw sum + the clamped realized payout in
 * paise, the counted time cost, the floor/cap clamp flags, and the session duration.
 * NO raw identity, NO phone/VPA, NO customer field — those are not in the completion
 * payload and are not declared here. Any free text the runner collects is EXCLUDED by
 * default (recorded as a redaction), like every other task.
 *
 * THE COUNTED-vs-DROPPED ASYMMETRY (codex HIGH): `payout.countedDealIds` are PROVEN
 * curated-pool members — `computeBeatTheClockPayout` admits an id ONLY if it resolves
 * to a real deal in the arm-invariant pool — so they identify CHOICES (e.g.
 * `data`/`mega`), never participants, and carry no PII. They ride as an `idArray` (a
 * controlled non-empty-string array; un-stringy elements dropped — never free text).
 * `droppedDealIds`, by contrast, are UNTRUSTED, UNRESOLVED client strings (unknown /
 * decoy / duplicate ids the participant POSTed verbatim) — a hostile client could
 * stuff a phone / VPA / customer id in there. Exporting them as an open id array would
 * breach the allowlist, so they are NOT emitted as ids at all: only the COUNT of
 * dropped claims (`payout.droppedDealCount`, the analytic "how many were rejected"
 * signal) crosses, and no participant-controlled string can ride this field.
 */
export const BEAT_THE_CLOCK_V1: BehaviorExportSchema = {
  id: "beat_the_clock.v1",
  fields: [
    // --- pre-session persona profile (collected BEFORE the timed session) ---
    {
      name: "budgetPressure",
      source: "persona.budgetPressure",
      type: "string",
      allow: ["tight", "ok", "relaxed"],
    },
    {
      name: "shoppingStyle",
      source: "persona.shoppingStyle",
      type: "string",
      allow: ["fast", "compare"],
    },
    {
      name: "riskAppetite",
      source: "persona.riskAppetite",
      type: "string",
      allow: ["safe", "balanced", "bold"],
    },
    // --- the A/B trial outcome + assigned arm (Experiment 2) ---
    // PRIMARY: the CONTINUOUS realized clamped ₹ (server-derived from the arm-invariant
    // payout). Scored on the signed MEAN difference. Replaces the ceilinged `converted`.
    { name: "earnedPaise", source: "earnedPaise", type: "number" },
    // BINARY sign-companion: payoutPaise >= BAR (₹30). The directional sign-proportion
    // read; server-derived. NOT "≥1 claim" (that ceilings ~100%).
    { name: "earnedAboveBar", source: "earnedAboveBar", type: "boolean" },
    // LEGACY binary (claims.length > 0). Kept declared for back-compat export of any
    // pre-Experiment-2 row; no longer the primary (it ceilinged at ~100%).
    { name: "converted", source: "converted", type: "boolean" },
    // PROVENANCE: the spec's FROZEN primary, stamped by the runtime. The export's
    // legacy fallback fires ONLY when this says the row is a `converted`-primary row —
    // never on field presence (codex P2), so a continuous row that lost `earnedPaise`
    // is never recast as a legacy conversion.
    {
      name: "primaryOutcomeField",
      source: "primaryOutcomeField",
      type: "string",
      allow: ["earnedPaise", "converted"],
    },
    {
      name: "arm",
      source: "arm",
      type: "string",
      allow: ["control", "treatment"],
    },
    // --- the server-side CHOICE AUDIT (the payout module's already-computed result,
    // beatTheClockPayout.ts). Read-only — none of these is a payout input. The deal
    // id arrays identify CHOICES (pool ids), not participants. ---
    {
      name: "payout.countedDealIds",
      source: "payout.countedDealIds",
      type: "idArray",
    },
    // The DROPPED claims are carried as a COUNT, NEVER the raw ids: dropped ids are
    // UNTRUSTED, UNRESOLVED client strings (unknown / decoy / duplicate ids the
    // participant POSTed verbatim) — a hostile client could stuff a phone / VPA in
    // there, so exporting them as an open id array would breach the allowlist (codex
    // HIGH). The count is the analytic signal ("how many claims were rejected"); the
    // carrier already replaces the strings with this number (beatTheClockRuntime.ts).
    {
      name: "payout.droppedDealCount",
      source: "payout.droppedDealCount",
      type: "number",
    },
    {
      name: "payout.rawClaimedPaise",
      source: "payout.rawClaimedPaise",
      type: "number",
    },
    {
      name: "payout.payoutPaise",
      source: "payout.payoutPaise",
      type: "number",
    },
    {
      name: "payout.countedTimeCostS",
      source: "payout.countedTimeCostS",
      type: "number",
    },
    { name: "payout.flooredUp", source: "payout.flooredUp", type: "boolean" },
    { name: "payout.cappedDown", source: "payout.cappedDown", type: "boolean" },
    {
      name: "payout.sessionDurationS",
      source: "payout.sessionDurationS",
      type: "number",
    },
    // Free text the runner may collect — EXCLUDED by default (A7 §6).
    { name: "reasonText", source: "reason", type: "freeText" },
  ],
  // DUAL DATA PRODUCTS (mirrors Guess the Price): the pre-trial persona profile and
  // the A/B outcome (`converted` under one of two arms). `metric` is `conversion`,
  // carried verbatim — never relabelled. The payout-audit fields stay in the flat
  // `behavior` block (they are CHOICE behavior, not a covariate nor the A/B outcome
  // metric) and ride neither data product, so Sidira #478 reads `ab_outcome`
  // uniformly with Guess the Price (arm + conversion outcome, nothing else).
  dataProducts: {
    personaProfile: ["budgetPressure", "shoppingStyle", "riskAppetite"],
    // CONTINUOUS primary (Experiment 2): the realized clamped ₹ `earnedPaise`, scored
    // on the signed MEAN difference, with the binary sign-companion `earnedAboveBar`
    // riding alongside. `metric` is `conversion`, carried verbatim. The payout-audit
    // fields stay in the flat `behavior` block (CHOICE behavior, neither covariate nor
    // outcome metric). GTP / battery keep their binary (`outcomeType` absent) shape.
    abOutcome: {
      metric: "conversion",
      primaryOutcome: "earnedPaise",
      armField: "arm",
      outcomeType: "continuous",
      binaryOutcomeField: "earnedAboveBar",
      // BACKWARD-COMPAT (codex P1/P2): an Experiment-1 row under this same schema id
      // carries only the legacy `converted` (no `earnedPaise`). The export falls back to
      // `converted` (binary) instead of nulling it — but ONLY when the runtime's
      // provenance stamp (`primaryOutcomeField`) marks the row as a `converted`-primary
      // row, so a true continuous row that lost `earnedPaise` is never recast.
      legacyBinaryPrimary: "converted",
      legacyDiscriminatorField: "primaryOutcomeField",
    },
  },
};

/**
 * `counter_intuition_battery.v1` — the ORIGINAL (v1) Counter-Intuition Battery
 * codebook (epic #98), kept REGISTERED as a LEGACY contract. The behavior schema
 * id is the VERSIONED export contract: completions already recorded under v1 carry
 * the v1 item payload paths (`items.choice_overload_biscuits.*`,
 * `items.zero_price_chocolate.*`, …), so the v1 schema must stay intact to project
 * them — replacing its fields in place would silently redact those rows at export
 * (codex P1). The NEW battery v2 item set lives in `COUNTER_INTUITION_BATTERY_V2`
 * under a NEW id; v1 is frozen here for backward-compatible export of old rows.
 */
export const COUNTER_INTUITION_BATTERY_V1: BehaviorExportSchema = {
  id: "counter_intuition_battery.v1",
  fields: [
    // --- pre-battery persona profile (collected BEFORE the items) ---
    {
      name: "riskAppetite",
      source: "persona.risk_appetite",
      type: "string",
      allow: ["low", "medium", "high"],
    },
    {
      name: "shoppingFrequency",
      source: "persona.shopping_frequency",
      type: "string",
      allow: ["rarely", "sometimes", "often"],
    },
    {
      name: "languagePreference",
      source: "persona.language_preference",
      type: "string",
      allow: ["english", "tamil", "bilingual"],
    },
    // --- v1 per-item arm + outcome (the ORIGINAL 6-item ids — FROZEN contract) ---
    { name: "decoy_app_plan.arm", source: "items.decoy_app_plan.arm", type: "string", allow: ["control", "treatment"] },
    { name: "decoy_app_plan.outcome", source: "items.decoy_app_plan.outcome", type: "boolean" },
    { name: "choice_overload_biscuits.arm", source: "items.choice_overload_biscuits.arm", type: "string", allow: ["control", "treatment"] },
    { name: "choice_overload_biscuits.outcome", source: "items.choice_overload_biscuits.outcome", type: "boolean" },
    { name: "zero_price_chocolate.arm", source: "items.zero_price_chocolate.arm", type: "string", allow: ["control", "treatment"] },
    { name: "zero_price_chocolate.outcome", source: "items.zero_price_chocolate.outcome", type: "boolean" },
    { name: "default_charity_addon.arm", source: "items.default_charity_addon.arm", type: "string", allow: ["control", "treatment"] },
    { name: "default_charity_addon.outcome", source: "items.default_charity_addon.outcome", type: "boolean" },
    { name: "payout_format_novel.arm", source: "items.payout_format_novel.arm", type: "string", allow: ["control", "treatment"] },
    { name: "payout_format_novel.outcome", source: "items.payout_format_novel.outcome", type: "boolean" },
    { name: "language_framing_novel.arm", source: "items.language_framing_novel.arm", type: "string", allow: ["control", "treatment"] },
    { name: "language_framing_novel.outcome", source: "items.language_framing_novel.outcome", type: "boolean" },
    // Free text the runner may collect — EXCLUDED by default (A7 §6).
    { name: "reasonText", source: "reason", type: "freeText" },
  ],
};

/**
 * `counter_intuition_battery.v2` — the Counter-Intuition Battery v2 codebook
 * (epic #107/#108). A NEW schema id (NOT an in-place edit of v1) because the
 * behavior schema id is the versioned export contract: v2 declares the NEW item
 * set's payload paths, while old v1 rows still project through the frozen v1 schema
 * above. The battery runs 6 INDEPENDENT within-subject items
 * (`COUNTER_INTUITION_BATTERY_ITEMS_V1` in `templates.ts`): 4 SCORED control-vs-
 * treatment mini-A/Bs and 2 FORWARD preference questions.
 *
 *   - SCORED (A/B) items declare a per-item `<id>.arm` (allow-listed
 *     `control`/`treatment`) AND a binary `<id>.outcome`. They export one
 *     `ab_outcome` block (arm + outcome + trueDirection + mechanism, bucket
 *     "scored").
 *   - FORWARD (preference) items declare ONLY a binary `<id>.outcome` (NO arm —
 *     they have no condition). They export one `ForwardOutcomeBlock` (chosen-value
 *     outcome + mechanism "preference", bucket "forward", NO arm, NO trueDirection).
 *
 * PROVISIONAL source paths: the live battery completion payload shape must be
 * confirmed against the real runner before the console export is wired. (Paths
 * assume an `items.<itemId>.{arm,outcome}` shape; a preference item omits `arm`.)
 */
export const COUNTER_INTUITION_BATTERY_V2: BehaviorExportSchema = {
  id: "counter_intuition_battery.v2",
  fields: [
    // --- pre-battery persona profile (collected BEFORE the items) ---
    {
      name: "riskAppetite",
      source: "persona.risk_appetite",
      type: "string",
      allow: ["low", "medium", "high"],
    },
    {
      name: "shoppingFrequency",
      source: "persona.shopping_frequency",
      type: "string",
      allow: ["rarely", "sometimes", "often"],
    },
    {
      name: "languagePreference",
      source: "persona.language_preference",
      type: "string",
      allow: ["english", "tamil", "bilingual"],
    },
    // --- SCORED (A/B) items: per-item arm + outcome ---
    {
      name: "decoy_app_plan.arm",
      source: "items.decoy_app_plan.arm",
      type: "string",
      allow: ["control", "treatment"],
    },
    {
      name: "decoy_app_plan.outcome",
      source: "items.decoy_app_plan.outcome",
      type: "boolean",
    },
    {
      name: "attribute_framing.arm",
      source: "items.attribute_framing.arm",
      type: "string",
      allow: ["control", "treatment"],
    },
    {
      name: "attribute_framing.outcome",
      source: "items.attribute_framing.outcome",
      type: "boolean",
    },
    {
      name: "ratio_bias.arm",
      source: "items.ratio_bias.arm",
      type: "string",
      allow: ["control", "treatment"],
    },
    {
      name: "ratio_bias.outcome",
      source: "items.ratio_bias.outcome",
      type: "boolean",
    },
    {
      name: "sunk_cost.arm",
      source: "items.sunk_cost.arm",
      type: "string",
      allow: ["control", "treatment"],
    },
    {
      name: "sunk_cost.outcome",
      source: "items.sunk_cost.outcome",
      type: "boolean",
    },
    // --- FORWARD (preference) items: outcome ONLY (no arm — no condition) ---
    {
      name: "payout_format.outcome",
      source: "items.payout_format.outcome",
      type: "boolean",
    },
    {
      name: "language_choice.outcome",
      source: "items.language_choice.outcome",
      type: "boolean",
    },
    // Free text the runner may collect — EXCLUDED by default (A7 §6).
    { name: "reasonText", source: "reason", type: "freeText" },
  ],
};

const DEFAULT_REGISTRY: ReadonlyMap<string, BehaviorExportSchema> = new Map([
  [SPLIT_THE_LOOT_V1.id, SPLIT_THE_LOOT_V1],
  [GUESS_THE_PRICE_V1.id, GUESS_THE_PRICE_V1],
  [BEAT_THE_CLOCK_V1.id, BEAT_THE_CLOCK_V1],
  // Both battery schema versions stay registered: v1 (legacy rows) + v2 (new item set).
  [COUNTER_INTUITION_BATTERY_V1.id, COUNTER_INTUITION_BATTERY_V1],
  [COUNTER_INTUITION_BATTERY_V2.id, COUNTER_INTUITION_BATTERY_V2],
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
    case "idArray": {
      if (!Array.isArray(raw)) return undefined;
      // Keep only non-empty string ids; drop non-strings / empties (never the row).
      // No `allow` set (ids are template-defined), but still strings-only — a payload
      // can never smuggle an object / free text through an id array.
      return raw.filter(
        (x): x is string => typeof x === "string" && x.length > 0,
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

/**
 * Split a sanitized `BehaviorBlock` into its two LABELLED data products (build
 * 5/5): the persona profile and the A/B outcome. Returns `null` when the schema
 * declares no `dataProducts` (a task type without a pre-trial persona — only the
 * flat `behavior` block applies).
 *
 * It reads ONLY the already-sanitized `behavior.values` (so the privacy guarantees
 * are inherited — nothing new leaves the raw payload), partitions the persona
 * fields into `personaProfile`, and assembles the `abOutcome` from the FROZEN
 * primary-outcome + arm fields, carrying the template `metric` VERBATIM. A value
 * sanitized away (absent/invalid) reads as null in the outcome / is simply absent
 * from the persona values — never fabricated. The `session_persistence` metric is
 * NEVER folded into `retention`: `metric` is copied through unchanged.
 */
export function splitDataProducts(
  behavior: BehaviorBlock,
  schema: BehaviorExportSchema,
): { personaProfile: PersonaProfileBlock; abOutcome: AbOutcomeBlock } | null {
  const map = schema.dataProducts;
  if (!map) return null;

  const personaValues: Record<string, BehaviorValue> = {};
  for (const name of map.personaProfile) {
    const v = behavior.values[name];
    if (v !== undefined) personaValues[name] = v;
  }

  const armRaw = behavior.values[map.abOutcome.armField];
  let primaryField = map.abOutcome.primaryOutcome;
  let outcomeRaw = behavior.values[primaryField];
  // CONTINUOUS primary (Beat the Clock Experiment 2): carry the numeric primary +
  // the binary sign-companion. A binary primary (GTP / battery) takes the legacy
  // path — `outcomeType`/binary fields are OMITTED so those rows are unchanged.
  let isContinuous = map.abOutcome.outcomeType === "continuous";

  // BACKWARD-COMPATIBILITY (codex P1/P2): a row written under this schema id by a
  // LEGACY `converted`-primary spec (Experiment 1) carries no `earnedPaise`, only the
  // binary `converted`. Export it on its declared `converted` rather than nulling the
  // only outcome it has. The trigger is the runtime's PROVENANCE STAMP
  // (`legacyDiscriminatorField` == the legacy primary), NEVER field presence: every BTC
  // payload carries `converted`, so a true Exp-2 row that merely LOST `earnedPaise`
  // (flat/no-payout, or malformed) must stay continuous and read `outcome: null` — it
  // is NOT recast as a legacy conversion. No stamp ⇒ no fallback (strict path).
  //
  // WHY STRICT-UNSTAMPED IS SAFE (the un-stamped legacy row codex asks about does not
  // exist): there are NO pre-change BTC completions — Senu is undeployed and no
  // `beat_the_clock.v1` row has ever been written (Experiment 1 never launched). Every
  // row written from this code forward IS stamped: the sole production writer
  // (pwa `buildBeatTheClockPayload` call) always threads `spec.primaryOutcome`, and a
  // parsed spec's `primaryOutcome` is a required non-empty string. So an un-stamped
  // `converted`-only row is genuinely ambiguous (legacy-vs-lost-continuous) AND
  // impossible in practice — we choose the safe, unambiguous reading (strict null) over
  // guessing a binary outcome from a field every payload happens to carry. Were Senu
  // ever to ship rows BEFORE this commit, a one-time backfill stamp would be the
  // migration — not a presence-based guess that the prior P2 correctly rejected.
  const discriminatorField = map.abOutcome.legacyDiscriminatorField;
  const stamped =
    discriminatorField !== undefined
      ? behavior.values[discriminatorField]
      : undefined;
  if (
    isContinuous &&
    map.abOutcome.legacyBinaryPrimary !== undefined &&
    stamped === map.abOutcome.legacyBinaryPrimary
  ) {
    primaryField = map.abOutcome.legacyBinaryPrimary;
    outcomeRaw = behavior.values[primaryField];
    isContinuous = false; // a legacy row IS the binary shape — don't claim continuous.
  }

  const abOutcome: AbOutcomeBlock = {
    kind: "ab_outcome",
    schema: schema.id,
    // VERBATIM — never session_persistence→retention.
    metric: map.abOutcome.metric,
    primaryOutcome: primaryField,
    arm: typeof armRaw === "string" ? armRaw : null,
    outcome: outcomeRaw === undefined ? null : outcomeRaw,
  };
  if (isContinuous) {
    abOutcome.outcomeType = "continuous";
    const binaryField = map.abOutcome.binaryOutcomeField;
    if (binaryField !== undefined) {
      const binRaw = behavior.values[binaryField];
      abOutcome.binaryOutcome = binRaw === undefined ? null : binRaw;
      abOutcome.binaryOutcomeField = binaryField;
    }
  }

  return {
    personaProfile: {
      kind: "persona_profile",
      schema: schema.id,
      values: personaValues,
    },
    abOutcome,
  };
}

/**
 * One battery item's export descriptor (epic #98, build B/3): the item id, the
 * metric its binary outcome rolls up to, and its hand-vetted ground-truth
 * `trueDirection`. PR B passes the curated `COUNTER_INTUITION_BATTERY_ITEMS_V1`
 * mapped onto this so `splitBatteryDataProducts` can emit one `ab_outcome` block
 * per item carrying its truth — the export never INFERS the direction.
 */
export interface BatteryItemExportDescriptor {
  /** The stable item id — the `items.<id>` key in the sanitized behavior values. */
  id: string;
  /** The item BUCKET: `"scored"` (an A/B item ⇒ `ab_outcome` block) or `"forward"`
   * (a preference item ⇒ `ForwardOutcomeBlock`). Derived from the curated item's
   * `kind`/`trueDirection`; the split function routes on it so a forward preference
   * is NEVER emitted as a hypothesis-tested A/B arm. */
  bucket: "scored" | "forward";
  /** The metric this item's outcome rolls up to (carried verbatim; e.g. "conversion"). */
  metric: string;
  /** The cognitive mechanism class (e.g. "framing", "sunk_cost", "preference"). */
  mechanism: string;
  /** The hand-vetted ground-truth direction. NON-null for a `"scored"` item; `null`
   * for a `"forward"` preference item (which carries no ground truth). */
  trueDirection: "treatment_higher" | "control_higher" | null;
}

/**
 * The HONEST top-level label every battery export carries (epic #107/#108). The
 * battery's `ab_outcome` blocks are a DIRECTIONAL SIGN-CHECK — they record whether
 * the measured effect's SIGN matches the literature's `trueDirection`, NOT a
 * validation of behavioral fidelity. This constant is stamped on the envelope meta
 * so downstream/customers can never over-read a sign-match as proof that Sidira
 * reproduces real behavior. (Forward preference items aren't even sign-checked —
 * they elicit a preference, full stop.)
 */
export const BATTERY_EXPORT_LABEL = {
  evidenceKind: "directional_sign_check",
  notValidation: true,
  note: "Battery ab_outcome blocks are a DIRECTIONAL SIGN-CHECK (does the measured effect's sign match the literature's trueDirection?), NOT behavioral validation. A sign-match is not proof of behavioral fidelity. Forward (preference) items are not sign-checked at all.",
} as const;

/**
 * Split a sanitized battery `BehaviorBlock` into its data products (epic #98; v2 =
 * #107/#108): ONE persona profile + one block PER battery item, ROUTED BY BUCKET:
 *   - a `"scored"` (A/B) item ⇒ an `ab_outcome` block (arm + outcome + non-null
 *     trueDirection + mechanism, bucket "scored");
 *   - a `"forward"` (preference) item ⇒ a `ForwardOutcomeBlock` (chosen-value
 *     outcome + mechanism "preference", bucket "forward", NO arm, NO trueDirection).
 *
 * Routing by bucket is the firewall that keeps a forward preference from EVER being
 * emitted as a hypothesis-tested A/B arm (a customer could otherwise over-read it).
 *
 * It reads ONLY the already-sanitized `behavior.values` (privacy guarantees
 * inherited — nothing new leaves the raw payload). A scored item reads `<id>.arm` /
 * `<id>.outcome`; a forward item reads only `<id>.outcome` (a value sanitized away
 * reads as null — never fabricated). The persona fields are the schema's non-item,
 * non-freeText fields. `session_persistence` is NEVER folded into `retention`.
 *
 * Returns `null` for an empty descriptor list — caller-side that means "not a battery".
 */
export function splitBatteryDataProducts(
  behavior: BehaviorBlock,
  schema: BehaviorExportSchema,
  items: readonly BatteryItemExportDescriptor[],
): {
  personaProfile: PersonaProfileBlock;
  abOutcomes: AbOutcomeBlock[];
  forwardOutcomes: ForwardOutcomeBlock[];
} | null {
  if (items.length === 0) return null;

  // The per-item arm/outcome field names this schema declares.
  const itemFieldNames = new Set<string>();
  for (const it of items) {
    itemFieldNames.add(`${it.id}.arm`);
    itemFieldNames.add(`${it.id}.outcome`);
  }

  // Persona profile = every declared field that is NOT a per-item arm/outcome and
  // NOT free text (free text is never in `values`). Present + valid values only.
  const personaValues: Record<string, BehaviorValue> = {};
  for (const field of schema.fields) {
    if (field.type === "freeText") continue;
    if (itemFieldNames.has(field.name)) continue;
    const v = behavior.values[field.name];
    if (v !== undefined) personaValues[field.name] = v;
  }

  const abOutcomes: AbOutcomeBlock[] = [];
  const forwardOutcomes: ForwardOutcomeBlock[] = [];
  for (const it of items) {
    const outcomeRaw = behavior.values[`${it.id}.outcome`];
    const outcome = outcomeRaw === undefined ? null : outcomeRaw;
    if (it.bucket === "forward") {
      // FORWARD preference: no arm, no trueDirection — never an A/B (codex P2).
      forwardOutcomes.push({
        kind: "forward_outcome",
        schema: schema.id,
        bucket: "forward",
        metric: it.metric,
        itemId: it.id,
        mechanism: it.mechanism,
        outcome,
      });
      continue;
    }
    // SCORED (A/B): arm + outcome + non-null trueDirection + mechanism.
    const armRaw = behavior.values[`${it.id}.arm`];
    abOutcomes.push({
      kind: "ab_outcome",
      schema: schema.id,
      // VERBATIM per item — never folded across items or relabelled.
      metric: it.metric,
      primaryOutcome: `${it.id}.outcome`,
      arm: typeof armRaw === "string" ? armRaw : null,
      outcome,
      itemId: it.id,
      // Carry the descriptor's trueDirection VERBATIM — non-null for a live v2 scored
      // item, but an explicit `null` for the frozen v1 NOVEL items (a scored A/B with
      // no prior). Emitting null (rather than omitting the field) preserves the v1
      // contract so downstream distinguishes "novel/no prior" from "field absent"
      // (codex P2).
      trueDirection: it.trueDirection,
      mechanism: it.mechanism,
      bucket: "scored",
    });
  }

  return {
    personaProfile: {
      kind: "persona_profile",
      schema: schema.id,
      values: personaValues,
    },
    abOutcomes,
    forwardOutcomes,
  };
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
  /** The PERSONA PROFILE data product (build 5/5) — present only for task types
   * whose schema declares a `dataProducts` split (e.g. Guess the Price). Absent
   * for tasks with no pre-trial persona (Split the Loot). */
  personaProfile?: PersonaProfileBlock;
  /** The A/B OUTCOME data product (build 5/5) — present alongside `personaProfile`.
   * Carries the assigned arm + the frozen primary outcome under the template metric
   * (verbatim). Absent when the schema declares no split. */
  abOutcome?: AbOutcomeBlock;
  /** The PER-ITEM SCORED A/B OUTCOME data products (epic #98) — present only for a
   * BATTERY task type: ONE `ab_outcome` block per SCORED battery item, each carrying
   * its `metric` + non-null `trueDirection` + `mechanism` (bucket "scored") so
   * Sidira gets a predicted-vs-measured-vs-truth row per item. Mutually exclusive
   * with the single-outcome `abOutcome`. Absent for non-battery tasks. */
  abOutcomes?: AbOutcomeBlock[];
  /** The PER-ITEM FORWARD preference outcomes (battery v2 — epic #107/#108) — present
   * only for a BATTERY task type: ONE `ForwardOutcomeBlock` per preference item
   * (chosen-value outcome + mechanism "preference", bucket "forward", NO arm, NO
   * trueDirection). Kept SEPARATE from `abOutcomes` so a forward preference is never
   * read as a hypothesis-tested A/B arm. Absent for non-battery tasks. */
  forwardOutcomes?: ForwardOutcomeBlock[];
}

/**
 * The battery-task CURATED CATALOG (epic #98): which behavior-schema id is a
 * battery, and the curated item descriptors (id + metric + `trueDirection`) keyed
 * by item id. The curated items are the TRUST ROOT (`templates.ts`); the export
 * NEVER infers the direction. Keyed by schema id so the envelope build can branch a
 * battery row to `splitBatteryDataProducts`. (A flat map, not on the schema, so the
 * privacy-critical schema shape stays unchanged.)
 *
 * This is the FULL canonical catalog; the build emits a block only for the items a
 * row's payload ACTUALLY carries (a valid spec may run a curated SUBSET — codex P2),
 * so an unplayed item never appears as a fabricated null `ab_outcome`.
 */
/**
 * FROZEN legacy v1 battery item descriptors (codex P1). The original v1 battery
 * (epic #98) ran 6 scored A/B items whose ids/directions are GONE from the live
 * `templates.ts` (replaced by the v2 set). To keep exporting STRUCTURED data
 * products for completions already recorded under `counter_intuition_battery.v1`
 * — instead of silently degrading them to a flat behavior block — the v1 item
 * catalog is preserved verbatim here, mapped to the frozen v1 schema id. All six
 * v1 items were scored A/Bs (the v1 schema gives each an `.arm` field); their
 * `mechanism` is the original `effect` label and `trueDirection` is the original
 * curated direction (two NOVEL items were `null`). This catalog is never edited —
 * it is the historical contract for old rows.
 */
const COUNTER_INTUITION_BATTERY_V1_ITEMS: ReadonlyArray<BatteryItemExportDescriptor> =
  [
    { id: "decoy_app_plan", bucket: "scored", metric: "conversion", mechanism: "decoy", trueDirection: "treatment_higher" },
    { id: "choice_overload_biscuits", bucket: "scored", metric: "conversion", mechanism: "choice_overload", trueDirection: "control_higher" },
    { id: "zero_price_chocolate", bucket: "scored", metric: "conversion", mechanism: "zero_price", trueDirection: "treatment_higher" },
    { id: "default_charity_addon", bucket: "scored", metric: "conversion", mechanism: "default", trueDirection: "treatment_higher" },
    { id: "payout_format_novel", bucket: "scored", metric: "conversion", mechanism: "payout_format", trueDirection: null },
    { id: "language_framing_novel", bucket: "scored", metric: "conversion", mechanism: "language_framing", trueDirection: null },
  ];

const BATTERY_SCHEMA_ITEMS: ReadonlyMap<
  string,
  ReadonlyMap<string, BatteryItemExportDescriptor>
> = new Map([
  [
    // LEGACY v1 catalog — frozen, so old v1 rows still split into structured data
    // products (codex P1) rather than degrading to a flat behavior block.
    "counter_intuition_battery.v1",
    new Map(COUNTER_INTUITION_BATTERY_V1_ITEMS.map((d) => [d.id, d])),
  ],
  [
    // The LIVE v2 catalog — the current item set (the trust root in `templates.ts`).
    "counter_intuition_battery.v2",
    new Map(
      COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) => [
        i.id,
        {
          id: i.id,
          // A scored A/B item ⇒ "scored" bucket; a preference item ⇒ "forward".
          bucket: i.kind === "ab" ? ("scored" as const) : ("forward" as const),
          // Each battery item rolls up to a binary choice rate (conversion), the
          // battery template's metric (`templates.ts`).
          metric: "conversion",
          mechanism: i.mechanism,
          trueDirection: i.trueDirection,
        },
      ]),
    ),
  ],
]);

/**
 * The curated descriptors for the items a sanitized battery row ACTUALLY carries
 * (codex P2). A valid battery spec may run a curated SUBSET of the catalog, and the
 * runtime only records `<id>.arm`/`<id>.outcome` for the items it ran — so we emit
 * one `ab_outcome` per item PRESENT in this row's sanitized values, never one per
 * canonical item. An item with neither field present (never played) is omitted, not
 * fabricated as a null block. Returns the descriptors in the catalog's canonical
 * order. Returns null when the schema is not a battery.
 */
function batteryRowItems(
  schemaId: string,
  behavior: BehaviorBlock,
): BatteryItemExportDescriptor[] | null {
  const catalog = BATTERY_SCHEMA_ITEMS.get(schemaId);
  if (!catalog) return null;
  const present: BatteryItemExportDescriptor[] = [];
  for (const [id, descriptor] of catalog) {
    if (
      behavior.values[`${id}.arm`] !== undefined ||
      behavior.values[`${id}.outcome`] !== undefined
    ) {
      present.push(descriptor);
    }
  }
  return present;
}

export interface SenuExportEnvelope {
  envelope: typeof SENU_EXPORT_ENVELOPE_VERSION;
  meta: {
    studyId: string | null;
    generatedAt?: string;
    k: number;
    timeCoarsening: TimeCoarsening;
    emittedRows: number;
    /** The HONEST sign-check disclaimer (epic #107/#108) — present only when the
     * export contains battery rows. Tells downstream the `ab_outcome` blocks are a
     * DIRECTIONAL SIGN-CHECK, not behavioral validation. */
    battery?: typeof BATTERY_EXPORT_LABEL;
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
  //    Keep the resolved schema alongside so the dual-data-product split (build
  //    5/5) reads the SAME sanitized values — no second pass over rawPayload.
  const behaviorByRef = new Map<
    string,
    { behavior: BehaviorBlock; schema: BehaviorExportSchema }
  >();
  for (const row of rows) {
    const schema = getBehaviorSchema(row.behaviorSchemaId, options.registry);
    if (!schema) {
      throw new Error(
        `buildSenuExportEnvelope: no registered behavior schema "${row.behaviorSchemaId}"`,
      );
    }
    const ref = deriveAttemptRef(row.attemptId, options.exportSalt);
    behaviorByRef.set(ref, {
      behavior: sanitizeBehavior(row.rawPayload, schema),
      schema,
    });
  }

  // 2. Reuse the panel export verbatim (k-anonymity applied here, not re-coded).
  const panel = buildPanelExport(rows, options);

  // 3. Assemble envelope rows from the SURVIVING panel rows only.
  const envRows: EnvelopeRow[] = panel.rows.map((p) => {
    const entry = behaviorByRef.get(p.attemptRef);
    if (!entry) {
      // Invariant: every emitted row was sanitized in step 1 (attemptRef is a
      // per-completion unique key). A miss means a programming error upstream.
      throw new Error(
        "buildSenuExportEnvelope: surviving panel row has no behavior — attemptRef invariant broken",
      );
    }
    const { behavior, schema } = entry;
    // DATA PRODUCTS: a BATTERY task emits ONE persona profile + ONE `ab_outcome`
    // block PER item (epic #98); a single-outcome task with a `dataProducts` split
    // (build 5/5, Guess the Price) emits one persona + one `abOutcome`; a task with
    // neither (Split the Loot) emits only the flat `behavior` block. The battery
    // branch is checked FIRST (the battery schema declares no `dataProducts`, so it
    // would otherwise fall through and emit nothing).
    // A battery row emits one `ab_outcome` per item it ACTUALLY carries (a valid
    // spec may run a curated subset — codex P2), never one per canonical item.
    const batteryItems = batteryRowItems(schema.id, behavior);
    const batterySplit =
      batteryItems && batteryItems.length > 0
        ? splitBatteryDataProducts(behavior, schema, batteryItems)
        : null;
    const split = batterySplit ? null : splitDataProducts(behavior, schema);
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
      ...(batterySplit
        ? {
            personaProfile: batterySplit.personaProfile,
            // Scored A/B blocks and forward preference blocks are kept SEPARATE so a
            // forward preference is never read as a hypothesis-tested A/B (codex P2).
            abOutcomes: batterySplit.abOutcomes,
            forwardOutcomes: batterySplit.forwardOutcomes,
          }
        : split
          ? { personaProfile: split.personaProfile, abOutcome: split.abOutcome }
          : {}),
    };
  });

  // All rows are per-study (the repo reads one study at a time); derive the id.
  const firstRow = rows[0];
  const studyId = firstRow ? firstRow.studyId : null;

  // HONEST SIGN-CHECK LABEL (epic #107/#108): stamp the directional-sign-check
  // disclaimer on the meta whenever the export ACTUALLY EMITS battery data products,
  // so downstream/customers can never over-read a sign-match as behavioral validation.
  // Derived from the SURVIVING envelope rows (not raw input): if k-anonymity suppresses
  // every battery row, no battery block is emitted, so the label must not be stamped
  // (codex P3 — the flag describes the emitted rows, not the inputs).
  const hasBatteryRow = envRows.some(
    (r) => r.abOutcomes !== undefined || r.forwardOutcomes !== undefined,
  );

  return {
    envelope: SENU_EXPORT_ENVELOPE_VERSION,
    meta: {
      studyId,
      ...(options.generatedAt ? { generatedAt: options.generatedAt } : {}),
      k: panel.manifest.k,
      timeCoarsening: panel.manifest.timeCoarsening,
      emittedRows: panel.manifest.emittedRows,
      ...(hasBatteryRow ? { battery: BATTERY_EXPORT_LABEL } : {}),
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
