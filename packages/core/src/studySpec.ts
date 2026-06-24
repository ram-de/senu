/**
 * Study Studio — the typed `StudySpec`, the design-of-experiments contract a
 * Sidira study is authored under (epic #87, build 1/5). It is the bridge between
 * a `GameTemplate` (the reusable mechanic + its measurable outcome, `templates.ts`)
 * and a concrete experiment: which arms run, how participants are randomized into
 * them, the power assumptions the sample was sized under, and which behavior +
 * persona schemas the resulting export is projected through.
 *
 * THE ROLE-NAMED-ARMS RULE (locked Senu↔Sidira calibration contract §11): every
 * arm is named by its experimental ROLE, not its UI label — `calm` is the
 * `baseline` arm, `urgent` is the `manipulation` arm. `parseStudySpec` enforces
 * the design floor that makes a result interpretable: at least one `baseline`
 * arm AND at least one `manipulation` arm. A spec with arms but no contrast (all
 * baseline, or all manipulation) is REJECTED — there is nothing to measure.
 *
 * This is a PURE spec validator (no DB, no IO). It mirrors the registry/parse
 * discipline of `exportEnvelope.ts`: untrusted `unknown` in, a typed value or a
 * loud, field-scoped error out — never a half-valid object. Validation is
 * zod-backed (already a `@senu/core` dependency, used in `verifyCompletion.ts`)
 * with a thin custom layer for the cross-field design rules zod can't express
 * structurally (allocation length = arm count, allocation sums to 1, ≥1 of each
 * role).
 */

import { z } from "zod";
import type { GameTemplate } from "./templates.js";

/**
 * An arm's experimental ROLE. `baseline` = the control / no-manipulation
 * condition (`calm`); `manipulation` = the treatment under test (`urgent`). The
 * role — not the name — is what the analysis contrasts, so it is the thing
 * `parseStudySpec` validates for presence (≥1 of each).
 */
export type ArmRole = "baseline" | "manipulation";

/** One experimental arm: a role-named condition plus its template parameters. */
export interface StudyArm {
  /** The role-name, e.g. `calm` (baseline) / `urgent` (manipulation), §11. */
  name: string;
  role: ArmRole;
  /** Template-specific knobs for this arm (e.g. `{ anchorShown: true }`). */
  params: Record<string, unknown>;
}

/** Block randomization: fixed-size blocks, per-arm allocation weights summing to 1. */
export interface StudyRandomization {
  /** Participants per randomization block (positive integer). */
  blockSize: number;
  /**
   * Per-arm allocation weights, INDEX-ALIGNED to `arms`. Length MUST equal the
   * arm count and the weights MUST sum to 1 (within float tolerance) — a spec
   * whose allocation doesn't cover every arm, or over/under-allocates, is
   * rejected (you can't randomize into an arm you didn't weight).
   */
  allocation: number[];
}

/** The pre-registered power assumptions the sample size was derived under. */
export interface StudyPower {
  /** Minimum detectable effect (the smallest effect the study is powered for). */
  mde: number;
  /** Planned total sample size (positive integer). */
  n: number;
  /** Significance level, 0 < alpha < 1 (e.g. 0.05). */
  alpha: number;
}

/** The full authored study specification (epic #87). */
export interface StudySpec {
  /** The `GameTemplate` id this study instantiates (see `templates.ts`). */
  templateId: string;
  /** The experimental arms — at least one `baseline` and one `manipulation`. */
  arms: StudyArm[];
  /** The registered persona-schema id collected before the A/B trial. */
  personaSchema: string;
  /** The registered behavior-export-schema id the completion is projected through. */
  behaviorSchema: string;
  randomization: StudyRandomization;
  power: StudyPower;
  /** The primary outcome field name the analysis is pre-registered on (e.g. `bought`). */
  primaryOutcome: string;
}

// ---------------------------------------------------------------------------
// Validation — untrusted `unknown` → typed StudySpec, or a loud thrown error
// ---------------------------------------------------------------------------

/** Float tolerance for the "allocation sums to 1" check (rounding-safe). */
const ALLOCATION_SUM_TOLERANCE = 1e-9;

const armRoleSchema = z.enum(["baseline", "manipulation"]);

const studyArmSchema = z.object({
  name: z.string().min(1),
  role: armRoleSchema,
  // A record of arbitrary template params; absence is normalized to `{}` below.
  params: z.record(z.unknown()).default({}),
});

const randomizationSchema = z.object({
  blockSize: z.number().int().positive(),
  // Every weight must be STRICTLY POSITIVE: a declared arm that receives zero
  // allocation never runs, so `[1, 0]` would satisfy the role-contrast floor
  // structurally while randomizing nobody into the manipulation arm (codex P2).
  // A non-running arm must be removed from the spec, not zero-weighted.
  allocation: z.array(z.number().finite().positive()).min(1),
});

const powerSchema = z.object({
  mde: z.number().finite().positive(),
  n: z.number().int().positive(),
  // A significance level is a strict open-interval probability.
  alpha: z.number().gt(0).lt(1),
});

/** The structural (per-field) schema. Cross-field design rules are layered after. */
const studySpecSchema = z.object({
  templateId: z.string().min(1),
  arms: z.array(studyArmSchema).min(1),
  personaSchema: z.string().min(1),
  behaviorSchema: z.string().min(1),
  randomization: randomizationSchema,
  power: powerSchema,
  primaryOutcome: z.string().min(1),
});

/** Raised when `parseStudySpec` rejects off-schema or design-invalid input. The
 * `issues` carry zod's field-scoped messages (plus the cross-field design rules),
 * so a caller can surface exactly which part of the spec is wrong. */
export class StudySpecError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`invalid StudySpec: ${issues.join("; ")}`);
    this.name = "StudySpecError";
    this.issues = issues;
  }
}

/**
 * The OPTIONAL template envelope a spec is checked against (codex P2). When the
 * resolved `GameTemplate` is passed, `parseStudySpec` enforces that the spec
 * actually fits the mechanic it instantiates — not just that it's structurally
 * well-formed. Pass the value from `getGameTemplate(spec.templateId)`; omit it to
 * skip the template-compatibility layer (structure + design rules still run).
 */
export type StudySpecTemplate = Pick<
  GameTemplate,
  "id" | "behaviorSchemaId" | "personaSchemaId" | "capabilities"
>;

/** Apply the template's capability envelope; collect (never throw) violations. */
function templateIssues(spec: StudySpec, template: StudySpecTemplate): string[] {
  const issues: string[] = [];
  // The spec must instantiate THIS template (guards a mismatched template arg).
  if (spec.templateId !== template.id) {
    issues.push(
      `templateId: spec template "${spec.templateId}" does not match the provided template "${template.id}"`,
    );
  }
  // Schema ids must match the template's registered codebooks — a spec naming a
  // different behavior/persona schema would mislabel the export.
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
  // Arm count must fit the mechanic — more arms than the template supports would
  // silently lose arm data at export (the behavior schema only knows so many arms).
  if (spec.arms.length > template.capabilities.maxArms) {
    issues.push(
      `arms: ${spec.arms.length} arms exceed the template's maxArms (${template.capabilities.maxArms})`,
    );
  }
  // Arm NAME + ROLE must match the template's canonical binding (codex P2):
  //  - an off-list NAME (e.g. `control`/`treatment` instead of `calm`/`urgent`)
  //    parses structurally but is DROPPED at export by `sanitizeBehavior`, silently
  //    losing the arm assignment this validator claims to protect;
  //  - a swapped ROLE (`{ name: "calm", role: "manipulation" }`) would invert the
  //    preregistered contrast while exporting an apparently valid label — so the
  //    role must equal the template's binding for that name;
  //  - a duplicate name is indistinguishable in the export.
  const roleByName = new Map(
    template.capabilities.arms.map((a) => [a.name, a.role]),
  );
  const allowedNames = template.capabilities.arms.map((a) => a.name).join(", ");
  const seen = new Set<string>();
  for (const arm of spec.arms) {
    const expectedRole = roleByName.get(arm.name);
    if (expectedRole === undefined) {
      issues.push(
        `arms: arm name "${arm.name}" is not a supported arm of template "${template.id}" (${allowedNames})`,
      );
    } else if (expectedRole !== arm.role) {
      issues.push(
        `arms: arm "${arm.name}" must have role '${expectedRole}' in template "${template.id}", got '${arm.role}'`,
      );
    }
    if (seen.has(arm.name)) {
      issues.push(`arms: duplicate arm name "${arm.name}"`);
    }
    seen.add(arm.name);
  }
  // The primary outcome must be something the template can actually measure.
  if (!template.capabilities.measures.includes(spec.primaryOutcome)) {
    issues.push(
      `primaryOutcome: "${spec.primaryOutcome}" is not a measure of template "${template.id}" (${template.capabilities.measures.join(", ")})`,
    );
  }
  return issues;
}

/**
 * Validate untrusted input into a typed `StudySpec`, or throw `StudySpecError`.
 *
 * Three layers, mirroring `exportEnvelope`'s "typed value or loud error" discipline:
 *   1. STRUCTURE (zod): every field present + well-typed (non-empty strings,
 *      positive ints, strictly-positive finite weights, 0<alpha<1, ≥1 arm).
 *   2. DESIGN RULES (cross-field, zod can't express these structurally):
 *      - the experiment has a CONTRAST — ≥1 `baseline` AND ≥1 `manipulation` arm
 *        (the §11 role-named floor; all-baseline / all-manipulation is rejected);
 *      - `allocation.length === arms.length` (every arm is weighted);
 *      - the allocation weights SUM TO 1 (within float tolerance). Each weight is
 *        already strictly positive (a zero-weight arm never runs — codex P2);
 *      - FIXED-BLOCK realizability: every `blockSize × weight` is a whole number,
 *        so each block places whole participants per arm (codex P2).
 *   3. TEMPLATE ENVELOPE (only when a `template` is passed, codex P2): schema ids
 *      match the template's codebooks, arm count ≤ `maxArms`, each arm's NAME+ROLE
 *      matches the template's canonical `arms` binding (and names are unique), and
 *      `primaryOutcome` is one of the template's `measures` (a TRIAL outcome, never
 *      a pre-trial covariate) — so a spec can't parse and then lose arm/outcome
 *      data at export, invert the contrast, or preregister a covariate as outcome.
 *
 * All rule violations are collected, so a caller sees every problem at once
 * rather than fixing them one error at a time.
 */
export function parseStudySpec(
  input: unknown,
  template?: StudySpecTemplate,
): StudySpec {
  const parsed = studySpecSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) =>
      i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message,
    );
    throw new StudySpecError(issues);
  }

  const spec = parsed.data;
  const designIssues: string[] = [];

  // CONTRAST: the role-named floor (§11) — there must be something to measure.
  const hasBaseline = spec.arms.some((a) => a.role === "baseline");
  const hasManipulation = spec.arms.some((a) => a.role === "manipulation");
  if (!hasBaseline) {
    designIssues.push("arms: at least one arm must have role 'baseline'");
  }
  if (!hasManipulation) {
    designIssues.push("arms: at least one arm must have role 'manipulation'");
  }

  // ALLOCATION shape: one weight per arm.
  const { allocation, blockSize } = spec.randomization;
  if (allocation.length !== spec.arms.length) {
    designIssues.push(
      `randomization.allocation: length (${allocation.length}) must equal arm count (${spec.arms.length})`,
    );
  } else {
    // ALLOCATION normalization: weights must sum to 1 (a proper distribution).
    // Each weight is already strictly positive (schema), so every arm runs.
    const sum = allocation.reduce((acc, w) => acc + w, 0);
    if (Math.abs(sum - 1) > ALLOCATION_SUM_TOLERANCE) {
      designIssues.push(
        `randomization.allocation: weights must sum to 1 (got ${sum})`,
      );
    }
    // FIXED-BLOCK realizability: a block must place WHOLE participants per arm, so
    // every `blockSize * weight` must round to a POSITIVE INTEGER (≥ 1). It must be
    // integral (else the randomizer can't honor the ratio inside a block — e.g.
    // blockSize 3 + [0.5,0.5] demands 1.5/arm), AND it must be ≥ 1 so a vanishingly
    // small weight (e.g. 1e-10) that rounds to 0 participants/block can't sneak a
    // never-running arm past the strictly-positive weight check (codex P2). The
    // rounded count is what the randomizer would actually use.
    else {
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
        // The ROUNDED per-arm counts must total exactly blockSize. Each product can
        // be individually within integer tolerance yet the block over/under-fills
        // (e.g. blockSize 2e9 + [0.5, 0.5000000005] → counts that each round whole
        // but sum to blockSize+1). The block can't place a fractional remainder, so
        // reject (codex P3).
        const totalRounded = counts.reduce((s, { count }) => s + Math.round(count), 0);
        if (totalRounded !== blockSize) {
          designIssues.push(
            `randomization.allocation: rounded per-arm counts sum to ${totalRounded}, must equal blockSize (${blockSize})`,
          );
        }
      }
    }
  }

  // TEMPLATE ENVELOPE (optional): only when the caller passes the resolved template.
  if (template) designIssues.push(...templateIssues(spec, template));

  if (designIssues.length > 0) throw new StudySpecError(designIssues);

  return spec;
}

/** Non-throwing variant: `{ ok: true, spec }` or `{ ok: false, issues }`. Mirrors
 * the result-type discipline elsewhere in the package (e.g. `startTask`). */
export function safeParseStudySpec(
  input: unknown,
  template?: StudySpecTemplate,
): { ok: true; spec: StudySpec } | { ok: false; issues: string[] } {
  try {
    return { ok: true, spec: parseStudySpec(input, template) };
  } catch (err) {
    if (err instanceof StudySpecError) return { ok: false, issues: err.issues };
    throw err;
  }
}
