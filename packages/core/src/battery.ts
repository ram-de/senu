/**
 * Counter-Intuition Battery — the typed `BatteryStudySpec`, a MULTI-A/B-ITEM
 * study contract (epic #98, build A/3). Where a `StudySpec` (`studySpec.ts`)
 * authors ONE within-subject A/B trial under role-named arms, a battery authors
 * a SET of independent mini-A/Bs — each `BatteryItem` is its own control-vs-
 * treatment contrast, each participant independently randomized per item. It
 * exists so Sidira can be validated on a battery of COUNTER-INTUITIVE decisions
 * (decoy, choice-overload, zero-price, default, …) in a single study, each item
 * carrying a hand-vetted `trueDirection` ground truth (or `null` where the
 * literature gives no agreed sign — the NOVEL items).
 *
 * THE ROLE-NAMED-ARMS RULE (locked Senu↔Sidira calibration contract §11) still
 * holds, applied PER ITEM: `control` is the baseline (calm) condition, `treatment`
 * is the manipulation (urgent) condition. An item carries the two copies it
 * contrasts (`controlCopy` / `treatmentCopy`); they MUST differ, else the item has
 * no manipulation and nothing to measure.
 *
 * This is a PURE spec validator (no DB, no IO). It mirrors the registry/parse
 * discipline of `studySpec.ts` / `exportEnvelope.ts`: untrusted `unknown` in, a
 * typed value or a loud, field-scoped error out — never a half-valid object.
 * Validation is zod-backed (already a `@senu/core` dependency) with a thin custom
 * layer for the cross-field rules zod can't express structurally (≥1 item, each
 * item's control vs treatment copy distinct, allocation valid + realizable in
 * whole blocks, ≥1 DOCUMENTED item).
 *
 * It is ADDED ALONGSIDE the single-outcome path — `StudySpec`/`parseStudySpec`
 * are untouched. The single-outcome Guess-the-Price study stays byte-identical.
 */

import { z } from "zod";
import type { GameTemplate } from "./templates.js";

/**
 * The hand-vetted ground-truth direction of an item's effect — which arm the
 * literature says produces the HIGHER outcome rate. `treatment_higher` /
 * `control_higher` are the two documented signs; `null` is a NOVEL item whose
 * direction is an OPEN QUESTION (no agreed prior) — it still runs as a real A/B,
 * but it scores nothing against a known answer. At least one item in a battery
 * MUST be documented (non-null), so the battery can actually be scored.
 */
export type TrueDirection = "treatment_higher" | "control_higher" | null;

/** One discrete choice a participant may pick within an item (the label shown,
 * the machine-readable value recorded). */
export interface BatteryChoice {
  /** The participant-facing choice label. */
  label: string;
  /** The machine-readable value recorded for this choice. */
  value: string;
}

/**
 * One battery item: a self-contained within-subject mini-A/B. The participant is
 * INDEPENDENTLY randomized between `control` (calm/baseline) and `treatment`
 * (urgent/manipulation) for THIS item — the two arms differ only in the copy
 * shown (`controlCopy` vs `treatmentCopy`, which MUST differ). The binary
 * `outcomeField` is the item's measured outcome; `trueDirection` is its hand-
 * vetted ground truth (or `null` for a NOVEL item).
 */
export interface BatteryItem {
  /** Stable item id, unique within the battery (e.g. `decoy_app_plan`). */
  id: string;
  /** The counter-intuitive effect this item probes (e.g. `decoy`). Documentation
   * for the curator/reader; not validated against an enum (the template is the
   * trust root). */
  effect: string;
  /** The CONTROL (calm/baseline) condition copy shown to the participant. */
  controlCopy: string;
  /** The TREATMENT (urgent/manipulation) condition copy — MUST differ from control. */
  treatmentCopy: string;
  /** The discrete choices a participant picks among (≥2). This is the DEFAULT /
   * shared choice set; when an item's manipulation CHANGES the choice set between
   * arms (e.g. the decoy item adds a dominated option in treatment), declare the
   * arm-specific sets in `controlChoices` / `treatmentChoices` and this stays the
   * documentation-level superset the export schema is keyed on. */
  choices: BatteryChoice[];
  /** OPTIONAL per-arm choice set for the CONTROL (calm/baseline) arm. When absent,
   * the runner renders `choices`. Present when the manipulation alters the option
   * set itself (e.g. decoy) so a control participant never sees a treatment-only
   * option — the recorded contrast stays clean (codex P2). */
  controlChoices?: BatteryChoice[] | undefined;
  /** OPTIONAL per-arm choice set for the TREATMENT (urgent/manipulation) arm.
   * Absent ⇒ the runner renders `choices`. */
  treatmentChoices?: BatteryChoice[] | undefined;
  /** The binary outcome field name this item is measured on (e.g. `chose_premium`). */
  outcomeField: string;
  /** The hand-vetted ground-truth direction, or `null` for a NOVEL (open) item. */
  trueDirection: TrueDirection;
}

/** Per-item allocation between control and treatment (block randomization). The
 * SAME allocation applies to every item — each participant is independently
 * randomized per item under it. */
export interface BatteryRandomization {
  /** Participants per randomization block (positive integer). */
  blockSize: number;
  /**
   * The per-arm allocation weights for the two-arm `[control, treatment]` split,
   * INDEX-ALIGNED to `[control, treatment]`. Length MUST be exactly 2 (every item
   * is a two-arm A/B) and the weights MUST sum to 1 (within float tolerance).
   */
  allocation: number[];
}

/** The pre-registered power assumptions the battery's sample size was derived
 * under. `mde`/`alpha` are PER-ITEM; the validator applies a Bonferroni
 * correction across the battery's items (see `batteryValidator.ts`). */
export interface BatteryPower {
  /** Minimum detectable effect per item (smallest per-item effect powered for). */
  mde: number;
  /** Planned total sample size (positive integer). */
  n: number;
  /** Per-item significance level, 0 < alpha < 1 (e.g. 0.05) — Bonferroni-corrected
   * to alpha/k across the k items at validation time. */
  alpha: number;
}

/** The full authored battery specification (epic #98). SEPARATE from `StudySpec`:
 * a battery carries an `items` array of independent mini-A/Bs, not a single
 * arms+primaryOutcome trial. */
export interface BatteryStudySpec {
  /** The battery `GameTemplate` id this study instantiates (see `templates.ts`). */
  templateId: string;
  /** The battery's items — at least one, at least one of them documented. */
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

const trueDirectionSchema = z
  .enum(["treatment_higher", "control_higher"])
  .nullable();

const choiceSchema = z.object({
  label: z.string().min(1),
  value: z.string().min(1),
});

const batteryItemSchema = z.object({
  id: z.string().min(1),
  effect: z.string().min(1),
  controlCopy: z.string().min(1),
  treatmentCopy: z.string().min(1),
  // A discrete-choice item needs at least two options to choose between.
  choices: z.array(choiceSchema).min(2),
  // Per-arm choice sets are optional; when present each must also offer ≥2 options.
  controlChoices: z.array(choiceSchema).min(2).optional(),
  treatmentChoices: z.array(choiceSchema).min(2).optional(),
  outcomeField: z.string().min(1),
  trueDirection: trueDirectionSchema,
});

const randomizationSchema = z.object({
  blockSize: z.number().int().positive(),
  // Exactly two arms (control + treatment); both weights strictly positive so a
  // declared arm always runs (mirrors studySpec's zero-weight guard).
  allocation: z.array(z.number().finite().positive()).length(2),
});

const powerSchema = z.object({
  mde: z.number().finite().positive(),
  n: z.number().int().positive(),
  alpha: z.number().gt(0).lt(1),
});

/** The structural (per-field) schema. Cross-field rules are layered after. */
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
 * instantiates — not just that it's structurally well-formed. Pass
 * `getGameTemplate(spec.templateId)`; omit it to skip the template layer.
 */
export type BatterySpecTemplate = Pick<
  GameTemplate,
  "id" | "behaviorSchemaId" | "personaSchemaId" | "capabilities"
>;

/** Deterministic JSON of a battery item for verbatim comparison: object keys
 * sorted, optional choice arrays normalized so `undefined` and an absent key
 * compare equal. Items are plain data (strings + arrays of {label,value}), so a
 * stable stringify is a sound deep-equality. */
function stableItemKey(item: BatteryItem): string {
  const choiceKey = (cs: BatteryChoice[] | undefined): string =>
    JSON.stringify((cs ?? []).map((c) => [c.label, c.value]));
  return JSON.stringify([
    item.id,
    item.effect,
    item.controlCopy,
    item.treatmentCopy,
    choiceKey(item.choices),
    choiceKey(item.controlChoices),
    choiceKey(item.treatmentChoices),
    item.outcomeField,
    item.trueDirection,
  ]);
}

/** True iff a spec item is the canonical curated item verbatim (every field). */
function curatedItemEqual(a: BatteryItem, canonical: BatteryItem): boolean {
  return stableItemKey(a) === stableItemKey(canonical);
}

/** Apply the template's envelope to a battery; collect (never throw) violations.
 * Parallels `studySpec.ts`'s `templateIssues`: a battery must instantiate THIS
 * template, name its registered schema codebooks, and each item's `outcomeField`
 * must be one of the template's declared `measures` (so an item can't parse and
 * then have its outcome dropped at export). Each item is a two-arm A/B, so per-arm
 * count never exceeds `maxArms`; that arm-count check is N/A for a battery. */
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
  // Every item's outcome must be a TRIAL measure the template can emit — an
  // off-list outcome would be silently lost at export (parallels the single-
  // outcome path rejecting a non-measure primaryOutcome).
  const measures = new Set(template.capabilities.measures);
  // BATTERY-TEMPLATE REQUIREMENT (codex P2): a battery may only instantiate a
  // BATTERY template — one that declares its curated `batteryItems`. A spec pointed
  // at a SINGLE-OUTCOME template (e.g. `guess_the_price.v1`, which has no
  // `batteryItems`) must be rejected: that template's behavior schema has only flat
  // `arm`/`outcome` fields, so the per-item `<id>.arm`/`<id>.outcome` data the
  // battery contract relies on would be dropped or never exported.
  const curated = template.capabilities.batteryItems;
  if (!curated) {
    issues.push(
      `templateId: template "${template.id}" is not a battery template (it declares no curated batteryItems) — a battery cannot run against a single-outcome template`,
    );
    return issues;
  }

  // CURATED-ITEM TRUST ROOT (codex P2): each spec item's ID must be one of the
  // template's curated items (an undeclared id is DROPPED at export — the behavior
  // schema has no `<id>.arm`/`<id>.outcome` path), AND the item must match the
  // curated item VERBATIM (a spec may not keep a curated id while altering any
  // field — copy/choices/outcome/trueDirection — or downstream scoring would use
  // the literature ground truth for content that is no longer the vetted item).
  const curatedById = new Map(curated.map((i) => [i.id, i]));
  for (const item of spec.items) {
    if (!measures.has(item.outcomeField)) {
      issues.push(
        `items.${item.id}: outcomeField "${item.outcomeField}" is not a measure of template "${template.id}" (${template.capabilities.measures.join(", ")})`,
      );
    }
    {
      const canonical = curatedById.get(item.id);
      if (!canonical) {
        issues.push(
          `items.${item.id}: item id "${item.id}" is not a curated item of template "${template.id}" (${[...curatedById.keys()].join(", ")}) — its arm/outcome would be dropped at export`,
        );
      } else if (!curatedItemEqual(item, canonical)) {
        // The curated item is the trust root: the ENTIRE item is LOCKED. A spec may
        // not keep a curated id while altering ANY participant-facing field
        // (copy/choices) or its outcome/ground-truth — downstream scoring would
        // then use the literature ground truth for content that is no longer the
        // vetted item (codex P2). The id must carry the canonical item verbatim.
        issues.push(
          `items.${item.id}: a curated item must match template "${template.id}"'s canonical item verbatim — its copy/choices/outcome/trueDirection may not be overridden`,
        );
      }
    }
  }
  return issues;
}

/** Raised when `parseBatterySpec` rejects off-schema or design-invalid input.
 * `issues` carry zod's field-scoped messages plus the cross-field rules. */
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
 * Three layers (the third optional), mirroring `studySpec.ts`'s "typed value or
 * loud error" discipline:
 *   1. STRUCTURE (zod): every field present + well-typed (non-empty strings,
 *      positive ints, strictly-positive finite weights, 0<alpha<1, ≥1 item, each
 *      item ≥2 choices, exactly two allocation weights).
 *   2. DESIGN RULES (cross-field, zod can't express these structurally):
 *      - each item has a MANIPULATION — `controlCopy !== treatmentCopy` (an item
 *        whose two arms show the same copy has nothing to measure);
 *      - item ids are UNIQUE (a duplicate is indistinguishable in the export);
 *      - the battery has ≥1 DOCUMENTED item (`trueDirection !== null`) — a battery
 *        of only NOVEL items can't be scored against any known answer;
 *      - `allocation` weights SUM TO 1 (within float tolerance), and FIXED-BLOCK
 *        realizability holds: every `blockSize × weight` rounds to a whole integer
 *        ≥ 1 and the rounded counts total `blockSize` (each block places whole
 *        participants per arm — same rule the single-outcome path enforces).
 *
 *   3. TEMPLATE ENVELOPE (only when a `template` is passed, codex P2): schema ids
 *      match the template's codebooks, and each item's `outcomeField` is one of the
 *      template's `measures` — so a battery can't parse and then lose item-outcome
 *      data at export.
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

  const spec = parsed.data;
  const designIssues: string[] = [];

  // PER-ITEM MANIPULATION + UNIQUE IDS.
  const seenIds = new Set<string>();
  for (const item of spec.items) {
    if (item.controlCopy === item.treatmentCopy) {
      designIssues.push(
        `items.${item.id}: controlCopy and treatmentCopy must differ (no manipulation under test)`,
      );
    }
    if (seenIds.has(item.id)) {
      designIssues.push(`items: duplicate item id "${item.id}"`);
    }
    seenIds.add(item.id);
  }

  // ≥1 DOCUMENTED item: a battery of only NOVEL items can't be scored.
  const documented = spec.items.filter((i) => i.trueDirection !== null);
  if (documented.length === 0) {
    designIssues.push(
      "items: at least one item must be documented (trueDirection !== null) — a battery of only NOVEL items can't be scored",
    );
  }

  // ALLOCATION: weights sum to 1, and fixed-block realizability (whole
  // participants per arm, rounded counts total blockSize). Same discipline as
  // the single-outcome path's randomization check.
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

/** Non-throwing variant: `{ ok: true, spec }` or `{ ok: false, issues }`. Mirrors
 * the result-type discipline of `safeParseStudySpec`. */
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
