/**
 * Counter-Intuition Battery — the typed `BatteryStudySpec`, a MULTI-ITEM study
 * contract (epic #98; battery v2 = epic #107 / #108). A `StudySpec`
 * (`studySpec.ts`) authors ONE within-subject A/B trial under role-named arms; a
 * battery authors a SET of independent mini-tasks. It exists so Sidira can be
 * checked against a battery of COUNTER-INTUITIVE decisions in a single study.
 *
 * BATTERY V2 — the item set is now a DISCRIMINATED UNION on `kind`:
 *   - `kind: "ab"`         — a SCORED control-vs-treatment contrast: two copies
 *                            (`controlCopy`/`treatmentCopy`), optional per-arm
 *                            choice SETS, a NON-null `trueDirection` (the sign the
 *                            literature predicts the manipulation moves the
 *                            outcome). These are the items Sidira's sign-check
 *                            scores.
 *   - `kind: "preference"` — a FORWARD, single-condition preference question:
 *                            ONE `copy`, ONE `choices`, NO arms, and
 *                            `trueDirection: null`. There is NO hypothesis under
 *                            test — it is an HONEST elicitation of what people
 *                            prefer, never scored against a "right answer" and
 *                            never treated as an A/B arm.
 *
 * BILINGUAL COPY: every participant-facing string is a `LocalizedText`
 * (`{ en, ta? }`). `en` is AUTHORITATIVE. `ta` is a DRAFT Tamil translation —
 * see the BIG WARNING on `LocalizedText`: every `ta` string in the curated set
 * needs a native-speaker review pass before it is shown to participants. It is
 * NOT final copy.
 *
 * THE ROLE-NAMED-ARMS RULE (Senu↔Sidira calibration contract §11) holds PER AB
 * ITEM: `control` is the baseline condition, `treatment` is the manipulation.
 * An AB item carries the two copies it contrasts; they MUST differ, else the item
 * has no manipulation and nothing to measure. Preference items have no arms.
 *
 * This is a PURE spec validator (no DB, no IO). It mirrors the registry/parse
 * discipline of `studySpec.ts` / `exportEnvelope.ts`: untrusted `unknown` in, a
 * typed value or a loud, field-scoped error out — never a half-valid object.
 *
 * It is ADDED ALONGSIDE the single-outcome path — `StudySpec`/`parseStudySpec`
 * are untouched. The single-outcome Guess-the-Price study stays byte-identical.
 */

import { z } from "zod";
import type { GameTemplate } from "./templates.js";

/**
 * A participant-facing string in both languages.
 *
 * `en` is the AUTHORITATIVE copy — the validated, demand-cue-linted source of
 * truth. `ta` is an OPTIONAL Tamil translation.
 *
 * ╔══════════════════════════════════════════════════════════════════════════╗
 * ║ ⚠️  ALL `ta` STRINGS IN THE CURATED SET ARE DRAFT MACHINE/AUTHOR TRANSLATIONS ║
 * ║     AND MUST GET A NATIVE-SPEAKER REVIEW PASS BEFORE THEY ARE SHOWN TO       ║
 * ║     PARTICIPANTS. They are NOT final copy. Do not claim Tamil parity until   ║
 * ║     a fluent reviewer has signed off (tracked for D2/D3). When `ta` is       ║
 * ║     absent the runtime falls back to `en`.                                   ║
 * ╚══════════════════════════════════════════════════════════════════════════╝
 */
export interface LocalizedText {
  /** Authoritative English copy (validated + demand-cue-linted). */
  en: string;
  /** DRAFT Tamil translation — needs native-speaker review (see warning above). */
  ta?: string | undefined;
}

/**
 * The hand-vetted ground-truth direction of a SCORED (AB) item's effect — which
 * arm the literature says produces the HIGHER outcome rate. `treatment_higher` /
 * `control_higher` are the two signs an AB item carries; `null` is reserved for
 * PREFERENCE items, which test no hypothesis and score against no known answer.
 */
export type TrueDirection = "treatment_higher" | "control_higher" | null;

/** One discrete choice a participant may pick within an item (the label shown,
 * the machine-readable value recorded). The label is BILINGUAL. */
export interface BatteryChoice {
  /** The participant-facing choice label (bilingual; `en` authoritative). */
  label: LocalizedText;
  /** The machine-readable value recorded for this choice. */
  value: string;
}

/** The fields every battery item shares, regardless of `kind`. */
interface BatteryItemBase {
  /** Stable item id, unique within the battery (e.g. `decoy_app_plan`). */
  id: string;
  /** The binary outcome field name this item is measured on (e.g. `chose_target_plan`). */
  outcomeField: string;
  /**
   * The MECHANISM CLASS this item probes (e.g. `context_comparison`, `framing`,
   * `sunk_cost`, `preference`). Documentation for the curator/reader + an export
   * tag so downstream can group items by the cognitive mechanism under study. Not
   * validated against a closed enum (the template is the trust root); for a
   * preference item it is the literal `"preference"`.
   */
  mechanism: string;
}

/**
 * A SCORED battery item: a self-contained within-subject mini-A/B. The
 * participant is INDEPENDENTLY randomized between `control` (baseline) and
 * `treatment` (manipulation) for THIS item; the two arms differ in the copy shown
 * (`controlCopy` vs `treatmentCopy`, which MUST differ) and optionally in the
 * choice SET (`controlChoices`/`treatmentChoices` — e.g. the decoy item adds a
 * dominated option only in treatment). `trueDirection` is its hand-vetted ground
 * truth and is NON-null (an AB item always has a predicted sign — a directionless
 * elicitation is a `preference` item instead).
 */
export interface BatteryAbItem extends BatteryItemBase {
  kind: "ab";
  /** The CONTROL (baseline) condition copy shown to the participant (bilingual). */
  controlCopy: LocalizedText;
  /** The TREATMENT (manipulation) condition copy — MUST differ from control (bilingual). */
  treatmentCopy: LocalizedText;
  /** The DEFAULT / shared choice set (≥2). When the manipulation changes the option
   * set between arms, declare the arm-specific sets in `controlChoices` /
   * `treatmentChoices`; this stays the documentation-level superset. */
  choices: BatteryChoice[];
  /** OPTIONAL per-arm choice set for the CONTROL arm. Absent ⇒ the runner renders
   * `choices`. Present when the manipulation alters the option set itself (decoy),
   * so a control participant never sees a treatment-only option (codex P2). */
  controlChoices?: BatteryChoice[] | undefined;
  /** OPTIONAL per-arm choice set for the TREATMENT arm. Absent ⇒ `choices`. */
  treatmentChoices?: BatteryChoice[] | undefined;
  /** The hand-vetted ground-truth direction — NON-null for a scored AB item. */
  trueDirection: Exclude<TrueDirection, null>;
}

/**
 * A FORWARD preference item: a single-condition elicitation of what participants
 * prefer. It has NO arms (one `copy`, one `choices`), tests NO hypothesis, and
 * carries `trueDirection: null`. It is NOT a control-vs-treatment contrast and
 * must NEVER be scored as one or exported as an A/B arm — it is an honest forward
 * question (e.g. "how would you like to be paid?"). `mechanism` is `"preference"`.
 */
export interface BatteryPreferenceItem extends BatteryItemBase {
  kind: "preference";
  /** The single participant-facing copy (bilingual; no control/treatment split). */
  copy: LocalizedText;
  /** The single choice set the participant picks among (≥2). */
  choices: BatteryChoice[];
  /** Always `null` — a preference item tests no hypothesis (enforced by parse). */
  trueDirection: null;
  /** Always `"preference"` (enforced by parse). */
  mechanism: "preference";
}

/** A battery item: either a SCORED AB contrast or a FORWARD preference question. */
export type BatteryItem = BatteryAbItem | BatteryPreferenceItem;

/** Per-item allocation between control and treatment (block randomization). The
 * SAME allocation applies to every AB item — each participant is independently
 * randomized per AB item under it. (Preference items have no arms; they ignore it.) */
export interface BatteryRandomization {
  /** Participants per randomization block (positive integer). */
  blockSize: number;
  /**
   * The per-arm allocation weights for the two-arm `[control, treatment]` split,
   * INDEX-ALIGNED to `[control, treatment]`. Length MUST be exactly 2 and the
   * weights MUST sum to 1 (within float tolerance).
   */
  allocation: number[];
}

/** The pre-registered power assumptions the battery's sample size was derived
 * under. `mde`/`alpha` are PER-ITEM; the validator applies a Bonferroni
 * correction across the battery's SCORED (AB) items only (see `batteryValidator.ts`). */
export interface BatteryPower {
  /** Minimum detectable effect per item (smallest per-item effect powered for). */
  mde: number;
  /** Planned total sample size (positive integer). */
  n: number;
  /** Per-item significance level, 0 < alpha < 1 (e.g. 0.05) — Bonferroni-corrected
   * to alpha/k across the k SCORED items at validation time. */
  alpha: number;
}

/** The full authored battery specification. SEPARATE from `StudySpec`. */
export interface BatteryStudySpec {
  /** The battery `GameTemplate` id this study instantiates (see `templates.ts`). */
  templateId: string;
  /** The battery's items — at least one, and at least one SCORED (AB) item. */
  items: BatteryItem[];
  /** The registered persona-schema id collected before the battery. */
  personaSchema: string;
  /** The registered behavior-export-schema id the completion is projected through. */
  behaviorSchema: string;
  randomization: BatteryRandomization;
  power: BatteryPower;
  /** Whether the authored battery includes a comprehension check (the gate). */
  comprehensionRequired: boolean;
}

// ---------------------------------------------------------------------------
// Validation — untrusted `unknown` → typed BatteryStudySpec, or a loud thrown error
// ---------------------------------------------------------------------------

/** Float tolerance for the "allocation sums to 1" check (rounding-safe). */
const ALLOCATION_SUM_TOLERANCE = 1e-9;

const localizedTextSchema = z.object({
  en: z.string().min(1),
  // DRAFT Tamil (needs native review); optional, but non-empty when present.
  ta: z.string().min(1).optional(),
});

const choiceSchema = z.object({
  label: localizedTextSchema,
  value: z.string().min(1),
});

/** A SCORED AB item: two distinct copies, ≥2 choices, NON-null trueDirection. */
const abItemSchema = z.object({
  kind: z.literal("ab"),
  id: z.string().min(1),
  mechanism: z.string().min(1),
  controlCopy: localizedTextSchema,
  treatmentCopy: localizedTextSchema,
  choices: z.array(choiceSchema).min(2),
  controlChoices: z.array(choiceSchema).min(2).optional(),
  treatmentChoices: z.array(choiceSchema).min(2).optional(),
  outcomeField: z.string().min(1),
  // An AB item ALWAYS carries a predicted sign — null is a parse error here (a
  // directionless item must declare itself a `preference` item instead).
  trueDirection: z.enum(["treatment_higher", "control_higher"]),
});

/** A FORWARD preference item: single copy + single choices, no arms, null direction. */
const preferenceItemSchema = z.object({
  kind: z.literal("preference"),
  id: z.string().min(1),
  // A preference item's mechanism is the literal "preference" (it probes no
  // cognitive bias under a manipulation; it elicits a forward preference).
  mechanism: z.literal("preference"),
  copy: localizedTextSchema,
  choices: z.array(choiceSchema).min(2),
  outcomeField: z.string().min(1),
  // A preference item tests NO hypothesis — its direction is ALWAYS null. A
  // non-null value is a parse error (it would otherwise be scored as an A/B).
  trueDirection: z.null(),
});

/** The discriminated union on `kind`. zod routes by the literal and surfaces
 * field-scoped errors per variant. */
const batteryItemSchema = z.discriminatedUnion("kind", [
  abItemSchema,
  preferenceItemSchema,
]);

const randomizationSchema = z.object({
  blockSize: z.number().int().positive(),
  allocation: z.array(z.number().finite().positive()).length(2),
});

const powerSchema = z.object({
  mde: z.number().finite().positive(),
  n: z.number().int().positive(),
  alpha: z.number().gt(0).lt(1),
});

const batterySpecSchema = z.object({
  templateId: z.string().min(1),
  items: z.array(batteryItemSchema).min(1),
  personaSchema: z.string().min(1),
  behaviorSchema: z.string().min(1),
  randomization: randomizationSchema,
  power: powerSchema,
  comprehensionRequired: z.boolean(),
});

/**
 * The OPTIONAL template envelope a battery spec is checked against (codex P2,
 * mirroring `StudySpecTemplate`). When the resolved battery `GameTemplate` is
 * passed, `parseBatterySpec` enforces that the spec actually FITS the template it
 * instantiates. Pass `getGameTemplate(spec.templateId)`; omit it to skip.
 */
export type BatterySpecTemplate = Pick<
  GameTemplate,
  "id" | "behaviorSchemaId" | "personaSchemaId" | "capabilities"
>;

/** Deterministic key for a `LocalizedText` (both languages, absent `ta` === ""). */
function localizedKey(t: LocalizedText): [string, string] {
  return [t.en, t.ta ?? ""];
}

/** Deterministic key for a choice array (bilingual labels + values). */
function choicesKey(cs: BatteryChoice[] | undefined): string {
  return JSON.stringify(
    (cs ?? []).map((c) => [localizedKey(c.label), c.value]),
  );
}

/** Deterministic JSON of a battery item for verbatim comparison. Items are plain
 * data, so a stable stringify is a sound deep-equality. Discriminated on `kind`. */
function stableItemKey(item: BatteryItem): string {
  if (item.kind === "ab") {
    return JSON.stringify([
      "ab",
      item.id,
      item.mechanism,
      localizedKey(item.controlCopy),
      localizedKey(item.treatmentCopy),
      choicesKey(item.choices),
      choicesKey(item.controlChoices),
      choicesKey(item.treatmentChoices),
      item.outcomeField,
      item.trueDirection,
    ]);
  }
  return JSON.stringify([
    "preference",
    item.id,
    item.mechanism,
    localizedKey(item.copy),
    choicesKey(item.choices),
    item.outcomeField,
    item.trueDirection,
  ]);
}

/** True iff a spec item is the canonical curated item verbatim (every field). */
function curatedItemEqual(a: BatteryItem, canonical: BatteryItem): boolean {
  return stableItemKey(a) === stableItemKey(canonical);
}

/** Deterministic key for a choice array using ONLY the authoritative `en` labels
 * (+ values) — the AUTHORITATIVE, default-rendered participant view. Used by the
 * manipulation check so a difference that exists ONLY in the draft `ta` labels
 * (which English participants never see, and which is unreviewed anyway) does NOT
 * count as a manipulation (codex P2). */
function enChoicesKey(cs: BatteryChoice[] | undefined): string {
  return JSON.stringify((cs ?? []).map((c) => [c.label.en, c.value]));
}

/**
 * True iff a SCORED AB item carries a REAL manipulation IN THE AUTHORITATIVE
 * ENGLISH view: control and treatment differ in EITHER the `en` copy OR the
 * resolved `en` choice SET. Some items manipulate the copy (sunk_cost: free vs
 * ₹200 ticket); others hold the copy identical and manipulate the choices (decoy
 * adds a dominated option; attribute_framing / ratio_bias reword the labels per
 * arm). An item where BOTH the `en` copy AND both resolved `en` choice sets match
 * has nothing under test for the default English participant.
 *
 * The comparison is `en`-ONLY by design (codex P2): `en` is the authoritative,
 * default-rendered locale, and a difference that lives ONLY in the unreviewed `ta`
 * draft must NOT pass the gate — an English participant would see no manipulation.
 * (The verbatim curated-item lock still compares BOTH languages via `choicesKey`;
 * that is a separate, stricter check.)
 */
export function abItemHasManipulation(item: BatteryAbItem): boolean {
  const copyDiffers = item.controlCopy.en !== item.treatmentCopy.en;
  const controlSet = enChoicesKey(item.controlChoices ?? item.choices);
  const treatmentSet = enChoicesKey(item.treatmentChoices ?? item.choices);
  return copyDiffers || controlSet !== treatmentSet;
}

/** Apply the template's envelope to a battery; collect (never throw) violations. */
function templateIssues(
  spec: BatteryStudySpec,
  template: BatterySpecTemplate,
): string[] {
  const issues: string[] = [];
  if (spec.templateId !== template.id) {
    issues.push(
      `templateId: spec template "${spec.templateId}" does not match the provided template "${template.id}"`,
    );
  }
  if (spec.behaviorSchema !== template.behaviorSchemaId) {
    issues.push(
      `behaviorSchema: "${spec.behaviorSchema}" must equal the template's "${template.behaviorSchemaId}"`,
    );
  }
  if (spec.personaSchema !== template.personaSchemaId) {
    issues.push(
      `personaSchema: "${spec.personaSchema}" must equal the template's "${template.personaSchemaId}"`,
    );
  }
  const measures = new Set(template.capabilities.measures);
  // BATTERY-TEMPLATE REQUIREMENT (codex P2): a battery may only instantiate a
  // BATTERY template — one that declares its curated `batteryItems`.
  const curated = template.capabilities.batteryItems;
  if (!curated) {
    issues.push(
      `templateId: template "${template.id}" is not a battery template (it declares no curated batteryItems) — a battery cannot run against a single-outcome template`,
    );
    return issues;
  }

  // CURATED-ITEM TRUST ROOT (codex P2): each spec item's ID must be one of the
  // template's curated items, AND the item must match it VERBATIM.
  const curatedById = new Map(curated.map((i) => [i.id, i]));
  for (const item of spec.items) {
    if (!measures.has(item.outcomeField)) {
      issues.push(
        `items.${item.id}: outcomeField "${item.outcomeField}" is not a measure of template "${template.id}" (${template.capabilities.measures.join(", ")})`,
      );
    }
    const canonical = curatedById.get(item.id);
    if (!canonical) {
      issues.push(
        `items.${item.id}: item id "${item.id}" is not a curated item of template "${template.id}" (${[...curatedById.keys()].join(", ")}) — its arm/outcome would be dropped at export`,
      );
    } else if (!curatedItemEqual(item, canonical)) {
      issues.push(
        `items.${item.id}: a curated item must match template "${template.id}"'s canonical item verbatim — its kind/copy/choices/outcome/trueDirection/mechanism may not be overridden`,
      );
    }
  }
  return issues;
}

/** Raised when `parseBatterySpec` rejects off-schema or design-invalid input. */
export class BatterySpecError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`invalid BatteryStudySpec: ${issues.join("; ")}`);
    this.name = "BatterySpecError";
    this.issues = issues;
  }
}

/**
 * Validate untrusted input into a typed `BatteryStudySpec`, or throw
 * `BatterySpecError`.
 *
 * Three layers (the third optional):
 *   1. STRUCTURE (zod): the discriminated union on `kind` — an `ab` item needs two
 *      distinct copies + a NON-null trueDirection; a `preference` item needs one
 *      copy, mechanism "preference", and a null trueDirection; every item ≥2
 *      choices; bilingual `en` non-empty; allocation/power well-formed.
 *   2. DESIGN RULES (cross-field):
 *      - each AB item has a MANIPULATION — `controlCopy.en !== treatmentCopy.en`;
 *      - item ids are UNIQUE;
 *      - the battery has ≥1 SCORED (AB) item — a battery of only preference items
 *        can be RUN but tests no hypothesis, so it can't be sign-checked;
 *      - `allocation` weights SUM TO 1 + fixed-block realizability.
 *   3. TEMPLATE ENVELOPE (only when a `template` is passed): schema ids match, each
 *      item's `outcomeField` is a template measure, ids are curated + verbatim.
 *
 * All rule violations are collected, so a caller sees every problem at once.
 */
export function parseBatterySpec(
  input: unknown,
  template?: BatterySpecTemplate,
): BatteryStudySpec {
  const parsed = batterySpecSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) =>
      i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message,
    );
    throw new BatterySpecError(issues);
  }

  const spec = parsed.data as BatteryStudySpec;
  const designIssues: string[] = [];

  // PER-AB-ITEM MANIPULATION + UNIQUE IDS (across all kinds). An AB item's
  // manipulation may live in the copy OR the choice set (codex P2); a preference
  // item has no arms, so it is exempt.
  const seenIds = new Set<string>();
  for (const item of spec.items) {
    if (item.kind === "ab" && !abItemHasManipulation(item)) {
      designIssues.push(
        `items.${item.id}: control and treatment must differ in copy or choice set (no manipulation under test)`,
      );
    }
    if (seenIds.has(item.id)) {
      designIssues.push(`items: duplicate item id "${item.id}"`);
    }
    seenIds.add(item.id);
  }

  // ≥1 SCORED (AB) item: a battery of only preference items tests no hypothesis,
  // so it can't be sign-checked against any known answer.
  const scored = spec.items.filter((i) => i.kind === "ab");
  if (scored.length === 0) {
    designIssues.push(
      "items: at least one item must be SCORED (kind:\"ab\") — a battery of only preference items tests no hypothesis and can't be sign-checked",
    );
  }

  // ALLOCATION: weights sum to 1, and fixed-block realizability.
  const { allocation, blockSize } = spec.randomization;
  const sum = allocation.reduce((acc, w) => acc + w, 0);
  if (Math.abs(sum - 1) > ALLOCATION_SUM_TOLERANCE) {
    designIssues.push(
      `randomization.allocation: weights must sum to 1 (got ${sum})`,
    );
  } else {
    const counts = allocation.map((w, i) => ({ w, i, count: blockSize * w }));
    const bad = counts.filter(
      ({ count }) =>
        Math.abs(count - Math.round(count)) > ALLOCATION_SUM_TOLERANCE ||
        Math.round(count) < 1,
    );
    if (bad.length > 0) {
      designIssues.push(
        `randomization.allocation: blockSize (${blockSize}) × weight must be a whole number ≥ 1 per arm — ` +
          bad
            .map(({ w, i, count }) => `arm ${i} (weight ${w}) → ${count}`)
            .join(", "),
      );
    } else {
      const totalRounded = counts.reduce(
        (s, { count }) => s + Math.round(count),
        0,
      );
      if (totalRounded !== blockSize) {
        designIssues.push(
          `randomization.allocation: rounded per-arm counts sum to ${totalRounded}, must equal blockSize (${blockSize})`,
        );
      }
    }
  }

  // TEMPLATE ENVELOPE (optional): only when the caller passes the resolved template.
  if (template) designIssues.push(...templateIssues(spec, template));

  if (designIssues.length > 0) throw new BatterySpecError(designIssues);

  return spec;
}

/** Non-throwing variant: `{ ok: true, spec }` or `{ ok: false, issues }`. */
export function safeParseBatterySpec(
  input: unknown,
  template?: BatterySpecTemplate,
): { ok: true; spec: BatteryStudySpec } | { ok: false; issues: string[] } {
  try {
    return { ok: true, spec: parseBatterySpec(input, template) };
  } catch (err) {
    if (err instanceof BatterySpecError) return { ok: false, issues: err.issues };
    throw err;
  }
}

/** Resolve a `LocalizedText` to the display string for a language, falling back
 * to the authoritative `en` when the Tamil draft is absent. Shared by the runtime
 * + any caller that renders item copy (the `ta` draft needs review — see
 * `LocalizedText`). */
export function localized(text: LocalizedText, lang: "en" | "ta" = "en"): string {
  return lang === "ta" ? (text.ta ?? text.en) : text.en;
}

/** Type guard: a SCORED AB item. */
export function isAbItem(item: BatteryItem): item is BatteryAbItem {
  return item.kind === "ab";
}

/** Type guard: a FORWARD preference item. */
export function isPreferenceItem(
  item: BatteryItem,
): item is BatteryPreferenceItem {
  return item.kind === "preference";
}
