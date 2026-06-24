/**
 * Counter-Intuition Battery — the PRE-FLIGHT VALIDATOR (epic #98, build A/3). The
 * battery analogue of `gameValidator.ts`'s `preFlightCheck`: given an authored
 * `BatteryStudySpec` (`battery.ts`), the battery `GameTemplate` it instantiates
 * (`templates.ts`), and launch-context inputs, it returns the ordered CHECKLIST
 * the studio UI renders — one `PreFlightCheck` (the SAME row shape) per invariant
 * — and a single `blocked` flag (true iff ANY check is a hard `block`).
 *
 * It REUSES the single-outcome machinery rather than forking it:
 *   - `safeParseBatterySpec` is the schema/design layer (never re-implemented);
 *   - `zTwoSided` + `Z_080` (exported from `gameValidator.ts`) are the SAME
 *     z-quantile + 80%-power constants the single-outcome power calc uses;
 *   - `findDemandCue` (exported from `gameValidator.ts`) is the SAME demand-cue
 *     heuristic — the lint list is single-sourced.
 *
 * THE BONFERRONI CHOICE (the one statistical difference from the single-outcome
 * path): a battery tests k SCORED items at once, so to hold the FAMILY-WISE error
 * rate at the authored `alpha`, each scored item is sized at the corrected per-item
 * level `alpha / k`. k is the count of SCORED (kind:"ab") items ONLY — FORWARD
 * preference items test no hypothesis, so they are NOT comparisons and must NOT
 * inflate the correction (counting them would over-correct and demand a needlessly
 * larger panel). A smaller per-comparison alpha means a LARGER two-sided critical
 * value `z_{1 − alpha/(2k)}`, which means a LARGER required N than the same item
 * tested alone — this is the price of running a battery, and it is the figure the
 * power gate enforces. (Bonferroni is conservative; it never under-corrects, so a
 * battery sized this way can never be over-confident across its items.)
 *
 * PURE: no DB, no IO. Untrusted-spec handling is delegated to
 * `safeParseBatterySpec` (never throws on bad input — returns issues), mirroring
 * the result-type discipline of the single-outcome validator.
 */

import { safeParseBatterySpec, abItemHasManipulation } from "./battery.js";
import type { BatteryStudySpec, LocalizedText } from "./battery.js";
import {
  zTwoSided,
  Z_080,
  findDemandCue,
  type PreFlightCheck,
  type PreFlightResult,
} from "./gameValidator.js";
import type { GameTemplate } from "./templates.js";

/** The launch-context inputs parse can't derive from the battery spec alone.
 * Mirrors `PreFlightOpts` but typed for the battery (no per-trial copy strings —
 * the validator lints the item copy carried in the spec itself). */
export interface BatteryPreFlightOpts {
  /** The resolved battery template (`getGameTemplate(spec.templateId)`). */
  template: GameTemplate;
  /** The size of the panel actually reachable for THIS battery (power denominator). */
  reachableN: number;
  /** Whether the authored battery includes a comprehension check (the gate). */
  hasComprehensionCheck: boolean;
}

// ---------------------------------------------------------------------------
// Power — the BLOCKING check, with a BONFERRONI correction across items.
// ---------------------------------------------------------------------------

/**
 * Required TOTAL sample size for the battery, two-sided, fixed 80% power,
 * conservative p=0.5 max-variance baseline (both proportions at 0.5, where
 * p(1−p)=0.25 is maximal — never under-powers), BONFERRONI-corrected across the
 * k = number-of-items so the family-wise error rate stays at the authored alpha.
 *
 *   k         = count of kind==="ab" items               (the number of SCORED comparisons)
 *   alphaCorr = alpha / k                                (per-item Bonferroni level)
 *   z         = z_{1 − alphaCorr/2} + z_{0.8}            (LARGER than the uncorrected z)
 *   perArm    = ceil( z² · (0.25 + 0.25) / mde² )        (count EACH arm needs, per item)
 *   requiredN = ceil( perArm / min(allocation) )         (size the smallest arm to perArm)
 *
 * Because every item is randomized within-subject (each participant sees every
 * item, independently assigned control/treatment per item), the SAME N enrolls
 * all k items — so the binding requirement is the single most-demanding per-item
 * N under the corrected alpha, not a sum across items. `zTwoSided` already returns
 * z_{1−x/2} for a tail x, so we pass `alphaCorr` and it yields z_{1 − alphaCorr/2}.
 *
 * FIXED BLOCKS: the total is rounded UP to the next whole multiple of `blockSize`
 * (enrollment happens in whole randomization blocks — same rule the single-
 * outcome path enforces). Allocation/blockSize are read defensively (schema_valid
 * owns their validity); fall back to a balanced two-arm split / one-per-arm block.
 *
 * EXPORTED (epic #98, build C/3) so the studio builder can DISPLAY the derived
 * required N and prefill the panel-size inputs from the SAME figure the `power`
 * gate below enforces — the UI never re-derives the Bonferroni math, so the
 * "needs ≥ N" line + the "use recommended" auto-fill can never drift from the
 * validator that blocks the launch.
 */
export function requiredBatterySampleSize(spec: BatteryStudySpec): {
  requiredN: number;
  k: number;
} {
  const { mde, alpha } = spec.power;
  // k = the number of SCORED (kind:"ab") comparisons ONLY. Preference items test no
  // hypothesis and are exempt from the correction (counting them would over-correct).
  // Floor at 1 so a degenerate all-preference spec (schema_valid blocks it anyway)
  // never divides by zero.
  const k = Math.max(1, spec.items.filter((i) => i.kind === "ab").length);

  // BONFERRONI: hold the family-wise error at `alpha` by testing each of the k
  // SCORED items at `alpha / k`. A smaller per-item alpha ⇒ a larger critical value
  // ⇒ a larger required N than the uncorrected single-comparison case.
  const alphaCorr = alpha / k;
  const z = zTwoSided(alphaCorr) + Z_080;

  // Conservative max-variance baseline (p=0.5 both arms): never under-powers.
  const variance = 0.25 + 0.25;
  const perArm = Math.ceil((z * z * variance) / (mde * mde));

  // Each item is a two-arm A/B; size the smallest-allocated arm to `perArm`.
  const alloc = spec.randomization?.allocation;
  const validWeights =
    Array.isArray(alloc) &&
    alloc.length === 2 &&
    alloc.every((w) => typeof w === "number" && Number.isFinite(w) && w > 0);
  const minWeight = validWeights ? Math.min(...(alloc as number[])) : 0.5;
  const baseRequired = Math.ceil(perArm / minWeight);

  // Round UP to a whole number of randomization blocks. Read blockSize defensively.
  const rawBlockSize = spec.randomization?.blockSize;
  const blockSize =
    typeof rawBlockSize === "number" &&
    Number.isInteger(rawBlockSize) &&
    rawBlockSize > 0
      ? rawBlockSize
      : 2;

  const requiredN = Math.ceil(baseRequired / blockSize) * blockSize;
  return { requiredN, k };
}

// ---------------------------------------------------------------------------
// The validator.
// ---------------------------------------------------------------------------

/**
 * Run the full pre-flight checklist for a Counter-Intuition Battery launch.
 *
 * Produces ONE `PreFlightCheck` per invariant (fixed order ⇒ stable studio
 * checklist), and sets `blocked` iff any check is a hard `block`. Every check is
 * binary (pass/block) — NEVER warns, exactly like the single-outcome validator.
 *
 * The checks, in order:
 *  1. `schema_valid`           — `safeParseBatterySpec` passes (blocks on issues).
 *  2. `manipulation_present`   — EVERY item's control vs treatment copy differ.
 *  3. `comprehension_gate`     — a comprehension check is present.
 *  4. `demand_cue_lint`        — no leading/demand phrase across ALL item copy.
 *  5. `power`                  — THE BLOCKING ONE: Bonferroni-corrected required N
 *                                (alpha/k) ≤ min(reachableN, planned n).
 *  6. `firewall_no_leakage`    — persona schema ≠ behavior schema.
 *
 * NON-THROWING for untrusted input: checks 2/5/6 read ONLY the VALIDATED
 * `parsed.spec` and run only when `parsed.ok`; when `schema_valid` blocks they
 * emit a "fix the schema first" block instead of dereferencing absent fields.
 * Check 3 reads only `opts`; check 4 reads validated item copy (only when ok).
 */
export function preFlightCheckBattery(
  spec: BatteryStudySpec,
  opts: BatteryPreFlightOpts,
): PreFlightResult {
  const { template, reachableN, hasComprehensionCheck } = opts;
  const checks: PreFlightCheck[] = [];

  // 1. SCHEMA_VALID — reuse the spec parser; never re-implement its checks here.
  // Pass the resolved `template` so the parse also enforces the template envelope
  // (templateId/schema-id match, each item's outcome is a template measure) — a
  // battery that doesn't fit its template must NOT pass the launch gate (codex P2).
  const parsed = safeParseBatterySpec(spec, template);
  checks.push({
    id: "schema_valid",
    label: "Schema & design rules",
    status: parsed.ok ? "pass" : "block",
    detail: parsed.ok
      ? "battery spec is structurally valid and fits the template envelope"
      : `invalid battery spec: ${parsed.issues.join("; ")}`,
  });

  // 2. MANIPULATION_PRESENT — every SCORED (AB) item must have a real manipulation:
  // control and treatment must differ in copy OR choice set. FORWARD preference
  // items have no arms and are EXEMPT from this row (they test no hypothesis).
  // (Parse already enforces this for AB items, but the battery surfaces it as its
  // own row so an author sees which invariant a fix targets.) Reads the VALIDATED spec.
  if (parsed.ok) {
    const abItems = parsed.spec.items.filter((i) => i.kind === "ab");
    const noManip = abItems.filter((i) => !abItemHasManipulation(i));
    const ok = noManip.length === 0;
    checks.push({
      id: "manipulation_present",
      label: "Manipulation present (every scored item)",
      status: ok ? "pass" : "block",
      detail: ok
        ? `all ${abItems.length} scored (A/B) items have a distinct control vs treatment manipulation (preference items exempt)`
        : `scored items with no manipulation (identical control/treatment copy + choices): ${noManip
            .map((i) => i.id)
            .join(", ")}`,
    });
  } else {
    checks.push({
      id: "manipulation_present",
      label: "Manipulation present (every item)",
      status: "block",
      detail: "manipulation could not be checked — fix the schema first",
    });
  }

  // 3. COMPREHENSION_GATE — the authored spec's `comprehensionRequired` is the
  // AUTHORITATIVE source: a battery that declares it does NOT require a
  // comprehension gate must NOT pass this row, even if the caller's launch context
  // claims one is present (the spec, not opts, decides — codex P2). When the spec
  // requires it, the gate ALSO needs the launch context to confirm one is actually
  // present (`hasComprehensionCheck`). The malformed-spec path can't read
  // `comprehensionRequired`, so it falls back to the opts flag alone. Pass iff the
  // spec requires a gate AND the launch context supplies one.
  const specRequiresComprehension = parsed.ok
    ? parsed.spec.comprehensionRequired
    : hasComprehensionCheck;
  const comprehensionOk = specRequiresComprehension && hasComprehensionCheck;
  checks.push({
    id: "comprehension_gate",
    label: "Comprehension gate",
    status: comprehensionOk ? "pass" : "block",
    detail: comprehensionOk
      ? "battery requires and includes a comprehension check before the items"
      : !specRequiresComprehension
        ? "spec sets comprehensionRequired=false — a comprehension gate is mandatory"
        : "no comprehension check present — participants may not understand the items",
  });

  // 4. DEMAND_CUE_LINT — scan ALL participant-facing text for leading/demand
  // phrases, using the SAME `findDemandCue` heuristic the single-outcome validator
  // uses. For an AB item that means BOTH copies (control + treatment) AND every
  // choice LABEL (shared + per-arm); for a preference item, its single `copy` + its
  // `choices` labels. A cue in a choice label like "Obviously pick premium" is just
  // as biasing as one in the copy (codex P2). BILINGUAL: the authoritative `en` is
  // always linted; the DRAFT `ta` is linted too (the heuristic is English phrases,
  // so this catches any English a Tamil draft embeds — harmless on pure Tamil).
  // Only meaningful when the spec parsed.
  if (parsed.ok) {
    const fromLocalized = (t: LocalizedText): string[] =>
      t.ta === undefined ? [t.en] : [t.en, t.ta];
    const copyStrings = parsed.spec.items.flatMap((i) => {
      const choiceLabels = (i.choices ?? []).flatMap((c) =>
        fromLocalized(c.label),
      );
      if (i.kind === "ab") {
        return [
          ...fromLocalized(i.controlCopy),
          ...fromLocalized(i.treatmentCopy),
          ...choiceLabels,
          ...(i.controlChoices ?? []).flatMap((c) => fromLocalized(c.label)),
          ...(i.treatmentChoices ?? []).flatMap((c) => fromLocalized(c.label)),
        ];
      }
      return [...fromLocalized(i.copy), ...choiceLabels];
    });
    const cue = findDemandCue(copyStrings);
    checks.push({
      id: "demand_cue_lint",
      label: "Demand-cue lint",
      status: cue === undefined ? "pass" : "block",
      detail:
        cue === undefined
          ? "no demand-cue phrases found in any item copy"
          : `demand-cue phrase found in item copy: "${cue}"`,
    });
  } else {
    checks.push({
      id: "demand_cue_lint",
      label: "Demand-cue lint",
      status: "block",
      detail: "item copy could not be linted — fix the schema first",
    });
  }

  // 5. POWER — THE BLOCKING ONE, with a BONFERRONI correction across the k items
  // (alpha/k). The gate binds on min(reachableN, planned n) ≥ requiredN — the
  // smaller of "can we recruit enough?" and "is the preregistered study even
  // sized to enroll enough?". NEVER warns. Reads the VALIDATED spec only.
  if (parsed.ok) {
    const mde = parsed.spec.power.mde;
    // FEASIBILITY: an absolute risk-difference MDE must lie in (0,1); mde ≥ 1 is
    // impossible and would otherwise require ~1 participant/arm.
    if (mde >= 1) {
      checks.push({
        id: "power",
        label: "Statistical power (Bonferroni-corrected)",
        status: "block",
        detail: `MDE ${mde} is infeasible — an absolute risk-difference MDE must be < 1`,
      });
    } else {
      const { requiredN, k } = requiredBatterySampleSize(parsed.spec);
      const plannedN = parsed.spec.power.n;
      const availableN = Math.min(reachableN, plannedN);
      const powered = availableN >= requiredN;
      checks.push({
        id: "power",
        label: "Statistical power (Bonferroni-corrected)",
        status: powered ? "pass" : "block",
        detail: `need N≥${requiredN} @ MDE ${mde}, ${k} items (Bonferroni α/${k}), reachable ${reachableN}, planned ${plannedN}`,
      });
    }
  } else {
    checks.push({
      id: "power",
      label: "Statistical power (Bonferroni-corrected)",
      status: "block",
      detail: "power could not be computed — fix the schema first",
    });
  }

  // 6. FIREWALL_NO_LEAKAGE — the persona schema and behavior schema must be
  // distinct (persona is collected pre-battery; conflating them leaks the pre-
  // battery signal into the behavioral readout). Reads the VALIDATED spec.
  if (parsed.ok) {
    const s = parsed.spec;
    const distinctSchemas = s.personaSchema !== s.behaviorSchema;
    checks.push({
      id: "firewall_no_leakage",
      label: "Persona/behavior firewall",
      status: distinctSchemas ? "pass" : "block",
      detail: distinctSchemas
        ? "persona and behavior schemas are distinct"
        : `persona schema "${s.personaSchema}" must differ from behavior schema "${s.behaviorSchema}"`,
    });
  } else {
    checks.push({
      id: "firewall_no_leakage",
      label: "Persona/behavior firewall",
      status: "block",
      detail: "firewall could not be checked — fix the schema first",
    });
  }

  const blocked = checks.some((c) => c.status === "block");
  return { checks, blocked };
}
