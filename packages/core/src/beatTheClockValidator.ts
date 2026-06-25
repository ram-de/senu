/**
 * Beat the Clock — the PRE-FLIGHT VALIDATOR (epic ram-de/senu#111). The
 * single-session timed-deal analogue of `gameValidator.ts`'s `preFlightCheck`:
 * given an authored `BeatTheClockSpec` (`beatTheClock.ts`), the Beat-the-Clock
 * `GameTemplate` it instantiates (`templates.ts`), and launch-context inputs, it
 * returns the ordered CHECKLIST the studio UI renders — one `PreFlightCheck` (the
 * SAME row shape) per invariant — and a single `blocked` flag (true iff ANY check
 * is a hard `block`).
 *
 * It REUSES the single-outcome machinery rather than forking it:
 *   - `safeParseBeatTheClockSpec` is the schema/design/template layer (never
 *     re-implemented);
 *   - `zTwoSided` + `Z_080` + `requiredSampleSize`-style power math + `findDemandCue`
 *     (exported from `gameValidator.ts`) are the SAME constants/heuristics the
 *     single-outcome and battery validators use — the statistics never fork.
 *
 * THE POWER GATE IS NOT WEAKENED: it is the SAME two-proportion, two-sided, 80%-
 * power, conservative p=0.5 max-variance sizing the single-outcome path uses, sized
 * for the smallest allocation weight and rounded up to whole randomization blocks.
 * `converted` is a binary trial outcome, so the single-outcome sizing applies
 * verbatim (no Bonferroni — there is ONE primary outcome, not a battery of k).
 *
 * PURE: no DB, no IO. Untrusted-spec handling is delegated to
 * `safeParseBeatTheClockSpec` (never throws on bad input — returns issues),
 * mirroring the result-type discipline of the other validators.
 */

import {
  safeParseBeatTheClockSpec,
  effectiveLever,
  BTC_DEFAULT_MIN_PAISE,
  BTC_DEFAULT_MAX_PAISE,
} from "./beatTheClock.js";
import type {
  BeatTheClockSpec,
  BtcLever,
  BtcLocalizedText,
} from "./beatTheClock.js";
import {
  zTwoSided,
  Z_080,
  findDemandCue,
  type PreFlightCheck,
  type PreFlightResult,
} from "./gameValidator.js";
import type { GameTemplate } from "./templates.js";

/** The launch-context inputs parse can't derive from the spec alone. Mirrors
 * `PreFlightOpts` but typed for Beat the Clock (the lint reads the lever copy
 * carried in the spec itself, so no separate `copyStrings`). */
export interface BeatTheClockPreFlightOpts {
  /** The resolved Beat-the-Clock template (`getGameTemplate(spec.templateId)`). */
  template: GameTemplate;
  /** The size of the panel actually reachable for THIS study (power denominator). */
  reachableN: number;
  /** Whether the authored study includes a comprehension check (the gate). */
  hasComprehensionCheck: boolean;
  /**
   * The population SD of `earnedPaise` in PAISE (from the non-ceiling sim,
   * `beatTheClockSim.test.ts`). REQUIRED when the spec's `primaryOutcome` is the
   * CONTINUOUS `earnedPaise` (Experiment 2): the power gate then sizes on the
   * two-sample MEAN test with this σ + the registered mean-difference MDE (in paise).
   * Ignored for the proportion primary (the legacy `converted`), which keeps the
   * two-proportion sizing. Absent + a continuous primary ⇒ the power check
   * BLOCKS ("supply the earnedPaise SD"), so a mean primary can never be sized as a
   * proportion by accident.
   */
  earnedPaiseSd?: number;
}

/** The CONTINUOUS Experiment 2 primary outcome — sized on the two-sample MEAN test
 * (needs `earnedPaiseSd`). The only other selectable primary is the legacy binary
 * `converted`, sized on the two-proportion test. (`earnedAboveBar` is the continuous
 * primary's sign-companion, not a selectable primary — see templates.ts `measures`.) */
const CONTINUOUS_PRIMARY_OUTCOME = "earnedPaise";

// ---------------------------------------------------------------------------
// Power — the BLOCKING check (single primary outcome, no Bonferroni).
// ---------------------------------------------------------------------------

/**
 * Required TOTAL sample size for the single binary primary outcome (`converted`):
 * a two-proportion z-test at the spec's `alpha` (two-sided), fixed 80% power,
 * conservative p=0.5 max-variance baseline (never under-powers), sized for the
 * smallest allocation weight, rounded UP to whole randomization blocks. This is
 * the SAME math `gameValidator.requiredSampleSize` uses; it is duplicated minimally
 * here only because that helper is typed for `StudySpec` (whose arms carry
 * `params`, not a Beat-the-Clock `lever`). The statistical constants
 * (`zTwoSided`/`Z_080`) ARE the shared, single-sourced ones — the formula does not
 * fork (codex: the gate is unchanged, just re-typed).
 *
 * EXPORTED so the studio builder can DISPLAY the derived required N and prefill the
 * panel-size inputs from the SAME figure the power gate enforces.
 */
export function requiredBeatTheClockSampleSize(spec: BeatTheClockSpec): {
  requiredN: number;
} {
  const { mde, alpha } = spec.power;
  const z = zTwoSided(alpha) + Z_080;

  // Conservative max-variance baseline (p = 0.5 both arms): never under-powers.
  const variance = 0.25 + 0.25;
  const perArm = Math.ceil((z * z * variance) / (mde * mde));
  const armCount = Math.max(1, spec.arms.length);

  // The least-allocated arm is the binding constraint. Read allocation defensively;
  // fall back to a balanced split.
  const alloc = spec.randomization?.allocation;
  const validWeights =
    Array.isArray(alloc) &&
    alloc.length === armCount &&
    alloc.every((w) => typeof w === "number" && Number.isFinite(w) && w > 0);
  const minWeight = validWeights
    ? Math.min(...(alloc as number[]))
    : 1 / armCount;
  const baseRequired = Math.ceil(perArm / minWeight);

  // Round UP to a whole number of randomization blocks. Read blockSize defensively.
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

/**
 * Required TOTAL sample size for the CONTINUOUS primary outcome `earnedPaise`
 * (Experiment 2): a TWO-SAMPLE MEAN (difference-in-means) z-test at the spec's
 * `alpha` (two-sided), fixed 80% power. This is the gate the Experiment 2 prereg
 * sizes on — the primary is now the continuous realized ₹, not a proportion, so the
 * proportion helper above (kept for the `earnedAboveBar` binary companion) is the
 * WRONG sizing for the primary.
 *
 * Formula (equal allocation, equal variance): per-arm
 *   n = (z_{1−α/2} + z_{0.80})² · 2σ² / Δ²
 * where σ (`sdPaise`) is the population SD of `earnedPaise` (in paise — from the
 * non-ceiling sim) and Δ (`spec.power.mde`) is the registered MINIMUM DETECTABLE mean
 * DIFFERENCE in paise. For an unequal split the binding (least-allocated) arm sets
 * the per-arm requirement, then we round UP to whole randomization blocks. The
 * statistical constants (`zTwoSided`/`Z_080`) are the SAME shared ones the proportion
 * gate uses — the statistics never fork, only the variance term differs (σ² for a
 * mean vs p(1−p) for a proportion).
 *
 * EXPORTED so the studio + the prereg test can show requiredN vs planned N.
 */
export function requiredBeatTheClockMeanSampleSize(
  spec: BeatTheClockSpec,
  sdPaise: number,
): { requiredN: number } {
  const { mde, alpha } = spec.power; // mde is a MEAN DIFFERENCE in paise here
  if (!(sdPaise > 0) || !Number.isFinite(sdPaise)) {
    throw new Error(
      `requiredBeatTheClockMeanSampleSize: sdPaise must be a positive finite number (got ${sdPaise})`,
    );
  }
  const z = zTwoSided(alpha) + Z_080;
  // Per-arm two-sample mean test: n = (z)² · 2σ² / Δ².
  const perArm = Math.ceil((z * z * 2 * sdPaise * sdPaise) / (mde * mde));
  const armCount = Math.max(1, spec.arms.length);

  // The least-allocated arm is the binding constraint (mirrors the proportion gate).
  const alloc = spec.randomization?.allocation;
  const validWeights =
    Array.isArray(alloc) &&
    alloc.length === armCount &&
    alloc.every((w) => typeof w === "number" && Number.isFinite(w) && w > 0);
  const minWeight = validWeights
    ? Math.min(...(alloc as number[]))
    : 1 / armCount;
  const baseRequired = Math.ceil(perArm / minWeight);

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

/**
 * The `earnedPaise` SD (paise) to size a study's power on, ADJUSTED for its payout
 * window (codex P2). The registered `BTC_EARNED_PAISE_SD_PAISE` (≈1248) was MEASURED
 * by the non-ceiling sim at the DEFAULT ₹20–₹60 window. `earnedPaise` is clamped to
 * `[minPaise, maxPaise]`, so a WIDER window admits MORE variance — sizing a wider
 * config on the default σ would UNDERSTATE required N and let an underpowered study
 * pass launch. We scale the registered σ by the clamp-WIDTH ratio relative to the
 * default, FLOORED at 1 so the value is CONSERVATIVE: a wider window raises σ (and N);
 * a narrower window keeps the default σ (never understates — a narrower clamp can only
 * REDUCE variance, so the default is already an over-, not under-, estimate). The
 * width is the dominant clamp bound on the SD; this stays conservative rather than
 * re-running the sim per config. Returns the registered σ verbatim at the default
 * window (so the default config is unchanged).
 */
export function beatTheClockEarnedPaiseSdForBounds(
  bounds: { minPaise: number; maxPaise: number },
  registeredSdPaise: number,
  defaultBounds: { minPaise: number; maxPaise: number } = {
    minPaise: BTC_DEFAULT_MIN_PAISE,
    maxPaise: BTC_DEFAULT_MAX_PAISE,
  },
): number {
  const configWidth = bounds.maxPaise - bounds.minPaise;
  const defaultWidth = defaultBounds.maxPaise - defaultBounds.minPaise;
  // Degenerate / non-positive widths ⇒ fall back to the registered σ (the gate's
  // schema parse rejects an inverted window before this matters).
  if (!(configWidth > 0) || !(defaultWidth > 0)) return registeredSdPaise;
  const ratio = Math.max(1, configWidth / defaultWidth);
  return registeredSdPaise * ratio;
}

// ---------------------------------------------------------------------------
// Manipulation contrast.
// ---------------------------------------------------------------------------

/** Deterministic JSON of a lever (keys sorted recursively) for verbatim equality.
 * Levers are plain data (no functions/cycles), so a stable stringify is a sound
 * deep-equality used by the manipulation check. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(",")}}`;
}

/** True iff two levers render IDENTICALLY to a participant — the Beat-the-Clock
 * analogue of the single-outcome `paramsEqual` check. Compares the NORMALIZED
 * (`effectiveLever`) forms so a no-op optional field — `savingsFraming:false`, a
 * `decoy:{enabled:false}`, an absent badge — can't make a semantically-neutral
 * treatment arm read as a real manipulation (codex P1). */
function leversEqual(a: BtcLever, b: BtcLever): boolean {
  return (
    stableStringify(effectiveLever(a)) === stableStringify(effectiveLever(b))
  );
}

/** Every participant-facing string a lever can introduce (the urgency badge label,
 * bilingual). The deal-pool copy itself is template-pinned (not authored per spec),
 * so the spec-level lint only covers what the AUTHOR adds via a lever. */
function leverCopyStrings(lever: BtcLever): string[] {
  const out: string[] = [];
  const push = (t: BtcLocalizedText | undefined) => {
    if (!t) return;
    out.push(t.en);
    if (t.ta !== undefined) out.push(t.ta);
  };
  push(lever.urgencyBadge?.label);
  return out;
}

// ---------------------------------------------------------------------------
// The validator.
// ---------------------------------------------------------------------------

/**
 * Run the full pre-flight checklist for a Beat the Clock launch.
 *
 * Produces ONE `PreFlightCheck` per invariant (fixed order ⇒ stable studio
 * checklist), and sets `blocked` iff any check is a hard `block`. Every check is
 * binary (pass/block) — NEVER warns, exactly like the other validators.
 *
 * The checks, in order:
 *  1. `schema_valid`        — `safeParseBeatTheClockSpec` (+ template envelope) passes.
 *  2. `payout_firewall`     — the arm-invariant payout window is well-formed
 *                             (min < max) — the choice→money stake exists and the
 *                             arm cannot change expected payout (§9).
 *  3. `power`               — THE BLOCKING ONE: required N ≤ min(reachableN, planned n).
 *  4. `manipulation_present`— the treatment arm's lever differs from every baseline lever.
 *  5. `firewall_no_leakage` — persona schema ≠ behavior schema; outcome not a covariate.
 *  6. `comprehension_gate`  — a comprehension check is present.
 *  7. `demand_cue_lint`     — no leading/demand phrase in the author-supplied lever copy.
 *
 * NON-THROWING for untrusted input: checks that need a well-formed spec read ONLY
 * the VALIDATED `parsed.spec` and run only when `parsed.ok`; otherwise they emit a
 * "fix the schema first" block. Check 6 reads only `opts`.
 */
export function preFlightCheckBeatTheClock(
  spec: BeatTheClockSpec,
  opts: BeatTheClockPreFlightOpts,
): PreFlightResult {
  const { template, reachableN, hasComprehensionCheck, earnedPaiseSd } = opts;
  const checks: PreFlightCheck[] = [];

  // 1. SCHEMA_VALID — reuse the spec parser (+ template envelope); never
  // re-implement its checks here.
  const parsed = safeParseBeatTheClockSpec(spec, template);
  checks.push({
    id: "schema_valid",
    label: "Schema & design rules",
    status: parsed.ok ? "pass" : "block",
    detail: parsed.ok
      ? "spec is structurally valid and fits the template envelope"
      : `invalid spec: ${parsed.issues.join("; ")}`,
  });

  // 2. PAYOUT_FIREWALL — the realized-payout window must be well-formed (min < max)
  // so a real choice→money stake exists and the floor/cap hold. The arm-invariance
  // of the payout is structural (the arm carries only a presentation `lever`, never
  // a payout knob — there is no field through which an arm could move money), and
  // `realizedPayoutPaise` depends ONLY on claimed deals + bounds. parse already
  // guarantees the window; we surface it as its own row.
  if (parsed.ok) {
    const { minPaise, maxPaise } = parsed.spec.payoutBounds;
    checks.push({
      id: "payout_firewall",
      label: "Payout firewall (arm-invariant)",
      status: "pass",
      detail: `realized payout = clamp(sum claimed, ${minPaise}, ${maxPaise}) paise — depends only on claimed deals, never the arm`,
    });
  } else {
    checks.push({
      id: "payout_firewall",
      label: "Payout firewall (arm-invariant)",
      status: "block",
      detail: "payout window could not be validated — fix the schema first",
    });
  }

  // 3. POWER — THE BLOCKING ONE. Sized on the PRIMARY OUTCOME (Experiment 2):
  //   - CONTINUOUS primary (`earnedPaise`): a two-sample MEAN test sized with the
  //     supplied `earnedPaiseSd` (σ, paise) + the registered mean-difference MDE (in
  //     paise). A continuous MDE is NOT a proportion, so the (0,1) feasibility check
  //     does NOT apply; instead the SD must be supplied (else BLOCK).
  //   - PROPORTION primary (the legacy binary `converted`): the unchanged
  //     two-proportion sizing with the (0,1) risk-difference feasibility check.
  // Binds on min(reachableN, planned n) ≥ requiredN. NEVER warns. Reads the VALIDATED spec only.
  if (parsed.ok) {
    const mde = parsed.spec.power.mde;
    const plannedN = parsed.spec.power.n;
    const isContinuous =
      parsed.spec.primaryOutcome === CONTINUOUS_PRIMARY_OUTCOME;
    if (isContinuous) {
      // CONTINUOUS PRIMARY (the Experiment 2 default): two-sample MEAN sizing.
      if (earnedPaiseSd === undefined || !(earnedPaiseSd > 0)) {
        checks.push({
          id: "power",
          label: "Statistical power",
          status: "block",
          detail: `primary outcome "${CONTINUOUS_PRIMARY_OUTCOME}" is continuous — supply earnedPaiseSd (the realized-₹ SD from the sim) so the mean-difference power can be sized`,
        });
      } else {
        // ADJUST σ for THIS study's payout window (codex P2): the supplied σ was
        // measured at the DEFAULT ₹20–₹60 clamp; a wider window admits more variance,
        // so size on the width-scaled (conservative, ≥ supplied) σ — never the bare
        // default — so a wider/longer config can't pass underpowered.
        const sizingSd = beatTheClockEarnedPaiseSdForBounds(
          parsed.spec.payoutBounds,
          earnedPaiseSd,
        );
        const { requiredN } = requiredBeatTheClockMeanSampleSize(
          parsed.spec,
          sizingSd,
        );
        const availableN = Math.min(reachableN, plannedN);
        const powered = availableN >= requiredN;
        checks.push({
          id: "power",
          label: "Statistical power",
          status: powered ? "pass" : "block",
          detail: `mean test: need N≥${requiredN} @ MDE ${mde}paise, σ=${Math.round(sizingSd)}paise (window-adjusted from ${earnedPaiseSd}), reachable ${reachableN}, planned ${plannedN}`,
        });
      }
    } else if (mde >= 1) {
      // PROPORTION primary FEASIBILITY: an absolute risk-difference MDE must lie in (0,1).
      checks.push({
        id: "power",
        label: "Statistical power",
        status: "block",
        detail: `MDE ${mde} is infeasible — an absolute risk-difference MDE must be < 1`,
      });
    } else {
      const { requiredN } = requiredBeatTheClockSampleSize(parsed.spec);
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

  // 4. MANIPULATION_PRESENT — at least one manipulation arm whose presentation
  // lever DIFFERS from every baseline arm's lever. If every arm's lever is
  // identical, there is no manipulation under test. Reads the VALIDATED spec.
  if (parsed.ok) {
    const baselineArms = parsed.spec.arms.filter((a) => a.role === "baseline");
    const manipulationArms = parsed.spec.arms.filter(
      (a) => a.role === "manipulation",
    );
    const hasRealManipulation = manipulationArms.some((m) =>
      baselineArms.every((b) => !leversEqual(m.lever, b.lever)),
    );
    checks.push({
      id: "manipulation_present",
      label: "Manipulation present",
      status: hasRealManipulation ? "pass" : "block",
      detail: hasRealManipulation
        ? "at least one treatment arm's presentation lever differs from every baseline arm"
        : "manipulation absent — every arm's presentation lever is identical (no A/B contrast)",
    });
  } else {
    checks.push({
      id: "manipulation_present",
      label: "Manipulation present",
      status: "block",
      detail: "manipulation could not be checked — fix the schema first",
    });
  }

  // 5. FIREWALL_NO_LEAKAGE — persona schema ≠ behavior schema (persona is collected
  // pre-session; conflating leaks the pre-trial signal into the behavioral readout),
  // AND the primary outcome must NOT be a template COVARIATE. Reads the VALIDATED spec.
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

  // 6. COMPREHENSION_GATE — a comprehension check must be present.
  checks.push({
    id: "comprehension_gate",
    label: "Comprehension gate",
    status: hasComprehensionCheck ? "pass" : "block",
    detail: hasComprehensionCheck
      ? "study includes a comprehension check before the session"
      : "no comprehension check — participants may not understand the task",
  });

  // 7. DEMAND_CUE_LINT — scan the AUTHOR-SUPPLIED lever copy (the urgency-badge
  // labels) for leading/demand phrases, using the SAME `findDemandCue` heuristic.
  // The deal-pool copy itself is template-pinned (reviewed in code), so only what an
  // author introduces per spec is linted here. Only meaningful when the spec parsed.
  if (parsed.ok) {
    const copyStrings = parsed.spec.arms.flatMap((a) =>
      leverCopyStrings(a.lever),
    );
    const cue = findDemandCue(copyStrings);
    checks.push({
      id: "demand_cue_lint",
      label: "Demand-cue lint",
      status: cue === undefined ? "pass" : "block",
      detail:
        cue === undefined
          ? copyStrings.length === 0
            ? "no author-supplied lever copy to lint"
            : "no demand-cue phrases found in lever copy"
          : `demand-cue phrase found in lever copy: "${cue}"`,
    });
  } else {
    checks.push({
      id: "demand_cue_lint",
      label: "Demand-cue lint",
      status: "block",
      detail: "lever copy could not be linted — fix the schema first",
    });
  }

  const blocked = checks.some((c) => c.status === "block");
  return { checks, blocked };
}
