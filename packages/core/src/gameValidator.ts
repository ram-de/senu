/**
 * Study Studio — the PRE-FLIGHT VALIDATOR (epic #87, build 2/5). This is the
 * deterministic LAUNCH GATE: given an authored `StudySpec` (`studySpec.ts`), the
 * `GameTemplate` it instantiates (`templates.ts`), and a handful of launch-context
 * inputs, it returns the ordered CHECKLIST the studio UI renders — one
 * `PreFlightCheck` per design-of-experiments invariant — and a single `blocked`
 * flag (true iff ANY check is a hard `block`).
 *
 * It REUSES build 1/5 — `safeParseStudySpec` is the schema/design/template layer,
 * never re-implemented here — and layers the LAUNCH-TIME checks parse can't see:
 * statistical power (the BLOCKING one — is the reachable panel large enough to
 * detect the registered MDE?), a real manipulation contrast (do the arms' params
 * actually differ?), the persona/behavior firewall, a comprehension gate, and a
 * demand-cue copy lint. Every check is a `pass`/`block` row with a human `detail`,
 * so the UI renders the same checklist this function computes — no second source
 * of truth.
 *
 * PURE: no DB, no IO. Untrusted-spec handling is delegated to `safeParseStudySpec`
 * (which never throws on bad input — it returns issues), mirroring the
 * result-type discipline of `verifyCompletion.ts` (a typed result, never a
 * half-valid object).
 */

import { safeParseStudySpec } from "./studySpec.js";
import type { StudySpec } from "./studySpec.js";
import type { GameTemplate } from "./templates.js";

/**
 * One row of the pre-flight checklist. `status` is binary by design: a check
 * either `pass`es or `block`s a launch (this validator NEVER "warns" — a soft
 * doubt that doesn't gate isn't a pre-flight check). `detail` is the
 * human-readable explanation the studio UI renders next to the row.
 */
export interface PreFlightCheck {
  id: string;
  label: string;
  status: "pass" | "block";
  detail: string;
}

/** The launch-context inputs parse can't derive from the spec alone. */
export interface PreFlightOpts {
  /** The resolved template the spec instantiates (`getGameTemplate(spec.templateId)`). */
  template: GameTemplate;
  /** The size of the panel actually reachable for THIS study (the power denominator). */
  reachableN: number;
  /** Whether the authored study includes a comprehension check (the gate, build #7). */
  hasComprehensionCheck: boolean;
  /** Participant-facing copy strings to lint for demand cues. Absent ⇒ nothing to lint. */
  copyStrings?: string[];
}

/** The aggregate result: the ordered checklist + a single launch-gate flag. */
export interface PreFlightResult {
  checks: PreFlightCheck[];
  /** True iff ANY check is a hard `block` — the studio's launch button gate. */
  blocked: boolean;
}

// ---------------------------------------------------------------------------
// Z-quantiles (no stats dependency — the two we need are hardcoded constants).
// ---------------------------------------------------------------------------

/**
 * z_{0.975} — the two-sided critical value at α = 0.05 (P(Z ≤ z) = 0.975).
 * Hardcoded to avoid a stats dependency; value to 9 dp from the standard normal
 * inverse CDF. The power calc below uses z_{1−α/2}, so this is only correct when
 * `alpha === 0.05`; other alphas are handled by `zUpperTail` (Acklam below).
 */
const Z_0975 = 1.959963985;
/** z_{0.80} — the 80%-power critical value (P(Z ≤ z) = 0.80). Exported so the
 * battery validator (`batteryValidator.ts`) sizes power on the SAME 80%-power
 * constant — the two validators must never fork their statistics (epic #98). */
export const Z_080 = 0.841621234;

/**
 * Inverse standard-normal CDF (quantile) via the Acklam rational approximation.
 * Returns z such that P(Z ≤ z) = p, for 0 < p < 1. Accurate to ~1.15e-9 in the
 * central region — ample for sizing an integer sample. Used so `alpha` can be
 * anything in (0,1), not just 0.05. (The two constants above are this function's
 * values at p=0.975 / p=0.80, kept literal for the common path + as a self-check.)
 *
 * Coefficients: Peter J. Acklam, "An algorithm for computing the inverse normal
 * cumulative distribution function" (2003).
 */
function invNormalCdf(p: number): number {
  // Rational-approximation coefficients (Acklam). Tuples (not number[]) so the
  // fixed-index reads below are typed as `number`, not `number | undefined`.
  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
    1.38357751867269e2, -3.066479806614716e1, 2.506628277459239,
  ] as const;
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
    6.680131188771972e1, -1.328068155288572e1,
  ] as const;
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
    -2.549732539343734, 4.374664141464968, 2.938163982698783,
  ] as const;
  const d = [
    7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
    3.754408661907416,
  ] as const;
  // The two break-points between the lower-tail, central, and upper-tail regions.
  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  if (p <= 0 || p >= 1) {
    throw new Error(`invNormalCdf: p must be in (0,1), got ${p}`);
  }

  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
    );
  }
  if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    return (
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) *
        q) /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
    );
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return (
    -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  );
}

/** z_{1−α/2}: the two-sided critical value. Uses the literal Z_0975 for the
 * common α=0.05 path, the Acklam approximation otherwise. `safeParseStudySpec`
 * admits any finite 0<α<1, so a vanishingly small α (e.g. 1e-16) would make
 * `1 − α/2` round to EXACTLY 1 in float and crash `invNormalCdf`. We instead use
 * the standard normal's SYMMETRY — z_{1−α/2} = −z_{α/2} = −invNormalCdf(α/2) —
 * which keeps the argument in the LOWER tail (α/2 stays strictly > 0 for any
 * representable α, down to ~1e-300), so the validator never throws AND a tinier α
 * yields a genuinely larger critical value (no flat cap — codex P2). */
export function zTwoSided(alpha: number): number {
  if (alpha === 0.05) return Z_0975;
  // `alpha/2` can UNDERFLOW to 0 for an extremely small α (e.g. Number.MIN_VALUE),
  // and invNormalCdf(0) throws. Floor the tail probability at the smallest positive
  // double so the helper stays in-domain — the validator must never throw (codex P3).
  const tail = Math.max(Number.MIN_VALUE, alpha / 2);
  return -invNormalCdf(tail);
}

// ---------------------------------------------------------------------------
// Power — the BLOCKING check.
// ---------------------------------------------------------------------------

/**
 * Required TOTAL sample size for a two-proportion z-test at the spec's `alpha`
 * (two-sided), fixed 80% power, treating `mde` as the ABSOLUTE risk difference
 * (p2 − p1).
 *
 * BASELINE ASSUMPTION: the per-arm variance term uses the WORST CASE — both
 * proportions at p = 0.5, where p(1−p) = 0.25 is MAXIMAL — so the sized N is
 * CONSERVATIVE and NEVER under-powers. We deliberately do NOT infer an optimistic
 * baseline rate from arm `params`: `StudySpec.power` carries no baseline-rate
 * field, and `safeParseStudySpec` does not validate or reserve arm-param keys, so
 * any matching knob (or stray param the template envelope tolerates) could shrink
 * the variance and slip an underpowered study past the gate (codex P1). A
 * less-conservative baseline must come from a validated power field, not from
 * `params`; until that field exists, p=0.5 stands for every study.
 *
 *   perArm    = ceil( (z_{1−α/2} + z_{0.8})² · (p1(1−p1) + p2(1−p2)) / mde² )
 *
 * `perArm` is the count EACH arm needs. The prescribed total is `perArm ×
 * arms.length` (the balanced-allocation total); under an IMBALANCED allocation the
 * smallest-weighted arm is the binding constraint — it must still reach `perArm`,
 * so the total is sized so the LEAST-allocated arm gets there (codex P1):
 *
 *   requiredN = ceil( perArm / min(allocation) )
 *
 * For a balanced split `min = 1/armCount`, so this reduces EXACTLY to `perArm ×
 * arms.length`. We do NOT discount the total for a larger-weighted arm — sizing on
 * the smallest share is what guarantees both arms clear `perArm` (e.g. `[0.9,0.1]`
 * needs ceil(393/0.1) = 3930, not 786, so the 10% arm still gets 393). Allocation
 * is read defensively: malformed/absent (schema_valid will have blocked) falls back
 * to a balanced split so this never throws.
 *
 * FIXED BLOCKS (codex P2): enrollment happens in WHOLE randomization blocks, so the
 * total is rounded UP to the next multiple of `blockSize` — the first realizable
 * full-block enrollment that meets the requirement (e.g. balanced `[0.5,0.5]` /
 * blockSize 4: perArm-total 786 ⇒ rounded to 788, since 786 isn't a multiple of 4).
 * blockSize is read defensively too (fallback: a one-per-arm block).
 *
 * EXPORTED (epic #98, build C/3) so the studio builder can DISPLAY the derived
 * required N and prefill the panel-size inputs from the SAME figure the `power`
 * gate below enforces — the UI never re-derives the power math, so the single-
 * outcome "needs ≥ N" line + the "use recommended" auto-fill can never drift from
 * the validator that blocks the launch.
 */
export function requiredSampleSize(spec: StudySpec): { requiredN: number } {
  const { mde, alpha } = spec.power;
  const z = zTwoSided(alpha) + Z_080;

  // Conservative max-variance baseline (p = 0.5 both arms): never under-powers.
  const variance = 0.25 + 0.25;
  const perArm = Math.ceil((z * z * variance) / (mde * mde));
  const armCount = Math.max(1, spec.arms.length);

  // The least-allocated arm is the binding constraint: total must let it reach
  // `perArm`. Read allocation defensively; fall back to a balanced split.
  const alloc = spec.randomization?.allocation;
  const validWeights =
    Array.isArray(alloc) &&
    alloc.length === armCount &&
    alloc.every((w) => typeof w === "number" && Number.isFinite(w) && w > 0);
  const minWeight = validWeights
    ? Math.min(...(alloc as number[]))
    : 1 / armCount;
  const baseRequired = Math.ceil(perArm / minWeight);

  // Round UP to a whole number of randomization blocks (codex P2). Read blockSize
  // defensively (schema_valid owns its validity); fall back to a one-per-arm block.
  const rawBlockSize = spec.randomization?.blockSize;
  const blockSize =
    typeof rawBlockSize === "number" &&
    Number.isInteger(rawBlockSize) &&
    rawBlockSize > 0
      ? rawBlockSize
      : armCount;

  const requiredN = Math.ceil(baseRequired / blockSize) * blockSize;
  return { requiredN };
}

// ---------------------------------------------------------------------------
// Manipulation contrast + firewall + demand-cue lint.
// ---------------------------------------------------------------------------

/** Order-insensitive deep equality for two arms' params (the manipulation check
 * asks whether a manipulation arm DIFFERS from every baseline arm). JSON-stable
 * because params are plain template knobs (no functions/cycles). */
function paramsEqual(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  return stableStringify(a) === stableStringify(b);
}

/** Deterministic JSON: object keys sorted recursively, so key ORDER doesn't make
 * two equal param sets look different. Arrays keep their order (it's meaningful). */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(",")}}`;
}

/**
 * Demand-cue / leading-phrase heuristic list. These are phrases that PUSH a
 * participant toward a "correct" answer (demand characteristics), which biases a
 * behavioral readout. Documented + intentionally small; matched case-insensitively
 * as substrings. Not exhaustive — a launch lint, not a linguistic model.
 */
export const DEMAND_CUE_PHRASES = [
  "most people",
  "obviously",
  "everyone agrees",
  "everyone knows",
  "the right answer",
  "the correct answer",
  "you should",
  "clearly",
  "of course",
  "as you know",
];

/** The first demand-cue phrase found across the copy strings, or undefined.
 * Exported so the battery validator lints item copy against the SAME phrase list
 * — the demand-cue heuristic must never fork (epic #98). */
export function findDemandCue(copyStrings: string[]): string | undefined {
  for (const raw of copyStrings) {
    const hay = raw.toLowerCase();
    for (const phrase of DEMAND_CUE_PHRASES) {
      if (hay.includes(phrase)) return phrase;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// The validator.
// ---------------------------------------------------------------------------

/**
 * Run the full pre-flight checklist for a study launch.
 *
 * Produces ONE `PreFlightCheck` per invariant (in a fixed order so the studio UI
 * renders a stable checklist), and sets `blocked` iff any check is a hard `block`.
 *
 * The checks, in order:
 *  1. `schema_valid`        — `safeParseStudySpec` (build 1/5) passes (blocks on issues).
 *  2. `randomization`       — block randomization + valid allocation (guaranteed by parse).
 *  3. `primary_outcome_frozen` — single primary outcome, a template MEASURE (parse-guaranteed).
 *  4. `power`               — THE BLOCKING ONE: reachableN ≥ requiredN for the MDE.
 *  5. `manipulation_present`— ≥1 manipulation arm whose params differ from every baseline arm.
 *  6. `firewall_no_leakage` — persona ≠ behavior schema; primaryOutcome isn't a covariate.
 *  7. `comprehension_gate`  — a comprehension check is present.
 *  8. `demand_cue_lint`     — no leading/demand phrase in the participant copy.
 *
 * NON-THROWING for untrusted input: checks that need a well-formed spec (3–6)
 * read ONLY the VALIDATED `parsed.spec` and run only when `parsed.ok`; when
 * `schema_valid` blocks (the spec may be missing `power`/`arms`/etc.), those rows
 * emit a "fix the schema first" block instead of dereferencing absent fields and
 * throwing (codex P2). Checks 7–8 read only `opts`, so they always run.
 * `schema_valid` is the row to fix first; the studio surfaces the whole list so
 * the author sees every problem at once.
 */
export function preFlightCheck(
  spec: StudySpec,
  opts: PreFlightOpts,
): PreFlightResult {
  const { template, reachableN, hasComprehensionCheck } = opts;
  const copyStrings = opts.copyStrings ?? [];
  const checks: PreFlightCheck[] = [];

  // 1. SCHEMA_VALID — reuse build 1/5; never re-implement its checks here.
  const parsed = safeParseStudySpec(spec, template);
  checks.push({
    id: "schema_valid",
    label: "Schema & design rules",
    status: parsed.ok ? "pass" : "block",
    detail: parsed.ok
      ? "spec is structurally valid and fits the template envelope"
      : `invalid spec: ${parsed.issues.join("; ")}`,
  });

  // 2. RANDOMIZATION — block randomization + allocation validity are guaranteed
  // by parse (allocation length = arm count, weights sum to 1, fixed-block
  // realizable). We surface it as its own row referencing the block size +
  // allocation. If the spec is off-schema, defer to schema_valid (this is a pass
  // row only when the structure that backs it parsed).
  if (parsed.ok) {
    const r = parsed.spec.randomization;
    checks.push({
      id: "randomization",
      label: "Server-side block randomization",
      status: "pass",
      detail: `block size ${r.blockSize}, allocation [${r.allocation.join(", ")}] (server-assigned, validated by parse)`,
    });
  } else {
    checks.push({
      id: "randomization",
      label: "Server-side block randomization",
      status: "block",
      detail: "randomization could not be validated — fix the schema first",
    });
  }

  // 3. PRIMARY_OUTCOME_FROZEN — exactly one primary outcome, and it is one of the
  // template's trial MEASURES (not a covariate). Parse already guarantees this
  // when ok; we surface it.
  if (parsed.ok) {
    checks.push({
      id: "primary_outcome_frozen",
      label: "Primary outcome frozen",
      status: "pass",
      detail: `primary outcome "${parsed.spec.primaryOutcome}" is a frozen template measure (${template.capabilities.measures.join(", ")})`,
    });
  } else {
    // Read the raw value defensively: a malformed `spec` may be null/a primitive
    // (not just a wrong-shaped object), so guard the property access before
    // touching it — the validator must never throw (codex P2).
    const po =
      typeof spec === "object" &&
      spec !== null &&
      typeof (spec as { primaryOutcome?: unknown }).primaryOutcome === "string"
        ? (spec as { primaryOutcome: string }).primaryOutcome
        : "(unset)";
    checks.push({
      id: "primary_outcome_frozen",
      label: "Primary outcome frozen",
      status: "block",
      detail: `primary outcome "${po}" could not be validated against the template measures — fix the schema first`,
    });
  }

  // 4. POWER — THE BLOCKING ONE. Required N for a two-proportion test at the
  // spec's alpha (two-sided), 80% power, conservative p=0.5 max-variance baseline,
  // sized for the smallest allocation weight. The gate checks BOTH operands the
  // study's power depends on: the REACHABLE panel (can we recruit enough?) AND the
  // PLANNED total `spec.power.n` (is the preregistered study even sized to enroll
  // enough?). A study planned to stop at n < requiredN is underpowered no matter
  // how large the panel, so the binding figure is min(reachableN, planned n) — we
  // block when that falls short of requiredN. NEVER warns. Reads the VALIDATED
  // `parsed.spec` only — a malformed spec (missing `power`/`arms`) defers to
  // schema_valid rather than dereferencing absent fields and throwing (codex P2).
  if (parsed.ok) {
    const mde = parsed.spec.power.mde;
    // FEASIBILITY: as an ABSOLUTE risk difference (p2 − p1) between two binary
    // proportions in [0,1], the MDE must lie in (0,1). An `mde ≥ 1` is impossible
    // and would otherwise divide by a huge `mde²` and require ~1 participant/arm —
    // green-lighting an impossible spec. parse only guarantees positivity, so we
    // block the impossible MDE here rather than sizing against it (codex P2).
    if (mde >= 1) {
      checks.push({
        id: "power",
        label: "Statistical power",
        status: "block",
        detail: `MDE ${mde} is infeasible — an absolute risk-difference MDE must be < 1`,
      });
    } else {
      const { requiredN } = requiredSampleSize(parsed.spec);
      const plannedN = parsed.spec.power.n;
      const availableN = Math.min(reachableN, plannedN);
      const powered = availableN >= requiredN;
      checks.push({
        id: "power",
        label: "Statistical power",
        status: powered ? "pass" : "block",
        detail: `need N≥${requiredN} @ MDE ${mde}, reachable ${reachableN}, planned ${plannedN}`,
      });
    }
  } else {
    checks.push({
      id: "power",
      label: "Statistical power",
      status: "block",
      detail: "power could not be computed — fix the schema first",
    });
  }

  // 5. MANIPULATION_PRESENT — at least one manipulation arm whose params DIFFER
  // from every baseline arm's params. If all arms are param-identical, there is
  // no manipulation under test. Reads the VALIDATED `parsed.spec` (codex P2).
  //
  // KNOWN LIMITATION (codex P2): this compares the FULL params object, so two arms
  // that differ ONLY by an extra/irrelevant key (e.g. baseline `{anchorShown:false}`
  // vs manipulation `{anchorShown:false, note:"x"}`) read as "different" even though
  // the documented manipulation knob is unchanged. The correct fix is to compare
  // only the template's DECLARED manipulation knobs — but `GameTemplate.capabilities`
  // (PR 1/5) declares no param-knob schema yet, so there is nothing to restrict the
  // comparison to. This is deferred to the template-knob schema work; until then the
  // task-specified deep-params-unequal contract stands, and `safeParseStudySpec`
  // does not yet constrain `params` either. Tracked for the follow-up PR.
  if (parsed.ok) {
    const baselineArms = parsed.spec.arms.filter((a) => a.role === "baseline");
    const manipulationArms = parsed.spec.arms.filter(
      (a) => a.role === "manipulation",
    );
    const hasRealManipulation = manipulationArms.some((m) =>
      baselineArms.every((b) => !paramsEqual(m.params, b.params)),
    );
    checks.push({
      id: "manipulation_present",
      label: "Manipulation present",
      status: hasRealManipulation ? "pass" : "block",
      detail: hasRealManipulation
        ? "at least one manipulation arm differs from every baseline arm in params"
        : "manipulation absent/too weak — arms do not differ",
    });
  } else {
    checks.push({
      id: "manipulation_present",
      label: "Manipulation present",
      status: "block",
      detail: "manipulation could not be checked — fix the schema first",
    });
  }

  // 6. FIREWALL_NO_LEAKAGE — the persona schema and behavior schema must be
  // distinct (persona is collected pre-trial; conflating them leaks the pre-trial
  // signal into the behavioral readout), AND the primary outcome must NOT be a
  // template COVARIATE (a persona item can't be the trial outcome). Reads the
  // VALIDATED `parsed.spec` (codex P2).
  if (parsed.ok) {
    const s = parsed.spec;
    const distinctSchemas = s.personaSchema !== s.behaviorSchema;
    const outcomeIsCovariate = template.capabilities.covariates.includes(
      s.primaryOutcome,
    );
    const firewallOk = distinctSchemas && !outcomeIsCovariate;
    checks.push({
      id: "firewall_no_leakage",
      label: "Persona/behavior firewall",
      status: firewallOk ? "pass" : "block",
      detail: firewallOk
        ? "persona and behavior schemas are distinct; primary outcome is not a pre-trial covariate"
        : !distinctSchemas
          ? `persona schema "${s.personaSchema}" must differ from behavior schema "${s.behaviorSchema}"`
          : `primary outcome "${s.primaryOutcome}" is a pre-trial covariate — it cannot be the trial outcome`,
    });
  } else {
    checks.push({
      id: "firewall_no_leakage",
      label: "Persona/behavior firewall",
      status: "block",
      detail: "firewall could not be checked — fix the schema first",
    });
  }

  // 7. COMPREHENSION_GATE — a comprehension check must be present (build #7).
  checks.push({
    id: "comprehension_gate",
    label: "Comprehension gate",
    status: hasComprehensionCheck ? "pass" : "block",
    detail: hasComprehensionCheck
      ? "study includes a comprehension check before the trial"
      : "no comprehension check — participants may not understand the task",
  });

  // 8. DEMAND_CUE_LINT — scan participant-facing copy for leading/demand phrases.
  // Empty/absent copy ⇒ nothing to flag ⇒ pass.
  const cue = findDemandCue(copyStrings);
  checks.push({
    id: "demand_cue_lint",
    label: "Demand-cue lint",
    status: cue === undefined ? "pass" : "block",
    detail:
      cue === undefined
        ? copyStrings.length === 0
          ? "no participant copy supplied to lint"
          : "no demand-cue phrases found in participant copy"
        : `demand-cue phrase found in copy: "${cue}"`,
  });

  const blocked = checks.some((c) => c.status === "block");
  return { checks, blocked };
}
