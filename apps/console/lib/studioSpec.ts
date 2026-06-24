/**
 * Study Studio — the PURE form↔spec bridge for the console builder (epic #87,
 * build 4/5). It turns the studio form's flat, operator-authored knobs into the
 * exact `StudySpec` + `PreFlightOpts` that `@senu/core`'s `preFlightCheck`
 * consumes, and runs that check.
 *
 * THE SINGLE-SOURCE-OF-TRUTH RULE: the builder UI and the server launch handler
 * BOTH go through this module, so the client preview of the gate and the
 * server-side re-validation compute from one identical `(spec, opts)`. The UI
 * never re-implements any check — `preFlightCheck` (the launch gate),
 * `getGameTemplate` (the registry), and `parseStudySpec` (the schema layer, via
 * preFlightCheck) are reused verbatim. This module ONLY assembles their inputs.
 *
 * No DB, no IO — same discipline as the core package it sits in front of. DB
 * persistence of an accepted spec is PR 5/5 (`study_specs`); this module stops at
 * "build the spec, run the gate".
 */

// Import from the CLIENT-SAFE studio subpath (not the main barrel): this module
// is pulled into the browser bundle by `StudioBuilder`, and the main barrel
// transitively imports `node:crypto`. The subpath re-exports only the pure spec
// validator + template registry + pre-flight gate. The server launch handler
// imports this same module — one source of truth for both sides of the gate.
import {
  GUESS_THE_PRICE_TEMPLATE_V1,
  COUNTER_INTUITION_BATTERY_TEMPLATE_V1,
  COUNTER_INTUITION_BATTERY_ITEMS_V1,
  getGameTemplate,
  preFlightCheck,
  preFlightCheckBattery,
  requiredSampleSize,
  requiredBatterySampleSize,
  type BatteryStudySpec,
  type PreFlightResult,
  type StudySpec,
} from "@senu/core/studio";

/** The battery template id — a form on this paradigm builds a `BatteryStudySpec`,
 * not a single-outcome `StudySpec`, and is gated by `preFlightCheckBattery`. */
export const BATTERY_TEMPLATE_ID = COUNTER_INTUITION_BATTERY_TEMPLATE_V1.id;

/** True iff the form's selected paradigm is the Counter-Intuition Battery. The
 * builder, the preview, and the launch handler all branch on this — a battery
 * authors a multi-item spec gated by `preFlightCheckBattery`; everything else is
 * the byte-identical single-outcome path. */
export function isBatteryForm(form: StudioForm): boolean {
  return form.templateId === BATTERY_TEMPLATE_ID;
}

/**
 * The flat, serializable form the studio builder POSTs to the launch endpoint and
 * feeds to the live gate. Mirrors exactly one Guess-the-Price A/B: the two
 * role-named arms (calm baseline / urgent manipulation), the urgent arm's price
 * anchor, the power inputs, the reachable panel size, the comprehension toggle,
 * and the participant copy linted for demand cues. Anything richer (multi-arm,
 * other templates) is out of scope for PR 4/5.
 */
export interface StudioForm {
  /** The template id the study instantiates (only `guess_the_price.v1` is active). */
  templateId: string;
  /** The price anchor shown to the `urgent` (manipulation) arm — the manipulation knob. */
  anchorLabel: string;
  /** Per-arm allocation: the share routed to the `calm` (baseline) arm, 0<x<1. */
  baselineShare: number;
  /** Participants per randomization block (positive integer). */
  blockSize: number;
  /** Minimum detectable effect (absolute risk difference, 0<mde<1). */
  mde: number;
  /** Planned total sample size (positive integer). */
  plannedN: number;
  /** Significance level (0<alpha<1). */
  alpha: number;
  /** The size of the panel actually reachable for this study (power denominator). */
  reachableN: number;
  /** Whether the study includes the pre-trial comprehension check (build #7 gate). */
  hasComprehensionCheck: boolean;
  /** Participant-facing copy strings linted for demand cues. */
  copyStrings: string[];
}

/** The sensible Guess-the-Price defaults the builder opens on — the canonical
 * 50/50 calm-vs-urgent A/B, mirroring `buildDefaultGuessThePriceSpec` (gameRuntime.ts).
 * The reachable panel + a slightly larger planned N default to PASS the gate so the
 * operator sees a green-light baseline they then perturb. */
export const DEFAULT_STUDIO_FORM: StudioForm = {
  templateId: GUESS_THE_PRICE_TEMPLATE_V1.id,
  anchorLabel: "₹2,999",
  baselineShare: 0.5,
  blockSize: 2,
  mde: 0.1,
  plannedN: 800,
  alpha: 0.05,
  reachableN: 800,
  hasComprehensionCheck: true,
  copyStrings: [
    "You'll see a product and its price. Decide whether you'd buy it.",
  ],
};

/**
 * Assemble the typed `StudySpec` the form authors. PURE — no validation here;
 * `preFlightCheck` (which delegates to `parseStudySpec`) is the one validator, so
 * an out-of-range form value flows through and is REJECTED by the gate rather than
 * silently fixed. The two arms are role-named (§11): `calm` is the baseline (no
 * anchor), `urgent` is the manipulation (anchor shown).
 */
export function buildSpecFromForm(form: StudioForm): StudySpec {
  // Pass the authored share THROUGH unmodified — never silently clamp a
  // degenerate value into a passing one (that would let the bridge, not the
  // gate, decide validity). An out-of-(0,1) share yields a non-positive /
  // >1 weight or a non-unit allocation sum, which `parseStudySpec` (via
  // `preFlightCheck`) rejects — so the gate stays the single validator. The
  // launch request schema additionally rejects an out-of-range share up front.
  const baseline = form.baselineShare;
  return {
    templateId: form.templateId,
    arms: [
      {
        name: "calm",
        role: "baseline",
        params: { anchorShown: false, anchorLabel: null },
      },
      {
        name: "urgent",
        role: "manipulation",
        params: { anchorShown: true, anchorLabel: form.anchorLabel },
      },
    ],
    personaSchema: GUESS_THE_PRICE_TEMPLATE_V1.personaSchemaId,
    behaviorSchema: GUESS_THE_PRICE_TEMPLATE_V1.behaviorSchemaId,
    randomization: {
      blockSize: form.blockSize,
      // Index-aligned to arms: [calm, urgent]. The urgent share is the remainder
      // so the two weights sum to exactly 1 (parse rejects a non-unit sum).
      allocation: [baseline, round1(1 - baseline)],
    },
    power: { mde: form.mde, n: form.plannedN, alpha: form.alpha },
    primaryOutcome: "bought",
  };
}

/**
 * Run the REAL pre-flight gate over a form. Resolves the template from the
 * registry (`getGameTemplate`) and runs `preFlightCheck` — never re-implements a
 * check. An UNKNOWN template id (e.g. a coming-soon paradigm somehow submitted)
 * is itself a blocking result, surfaced as a synthetic `template_known` block so
 * the gate stays a single, honest `PreFlightResult` rather than throwing.
 */
export function runStudioPreFlight(form: StudioForm): PreFlightResult {
  const template = getGameTemplate(form.templateId);
  if (!template) {
    return {
      checks: [
        {
          id: "template_known",
          label: "Template registered",
          status: "block",
          detail: `template "${form.templateId}" is not a registered game template`,
        },
      ],
      blocked: true,
    };
  }
  const spec = buildSpecFromForm(form);
  const result = preFlightCheck(spec, {
    template,
    reachableN: form.reachableN,
    hasComprehensionCheck: form.hasComprehensionCheck,
    copyStrings: form.copyStrings,
  });

  // ANCHOR AUTHORED — the urgent (manipulation) arm shows a price anchor, so its
  // label must be authored. A blank/whitespace anchor passes the core
  // `manipulation_present` check (the arms' params still differ by `anchorShown`),
  // but it leaves the manipulation copy empty. Surface it as its OWN gate row so
  // the DISPLAYED gate blocks (Launch disabled) — keeping the client preview and
  // the server's re-run (which calls this same function) in lockstep, with no
  // client/server validation mismatch (codex P2). This is a studio-form authoring
  // rule on top of the spec; it does not re-implement any core check.
  const anchorAuthored = form.anchorLabel.trim().length > 0;
  const checks = [
    ...result.checks,
    {
      id: "anchor_authored",
      label: "Anchor authored",
      status: anchorAuthored ? ("pass" as const) : ("block" as const),
      detail: anchorAuthored
        ? `urgent arm shows the price anchor "${form.anchorLabel.trim()}"`
        : "the urgent (manipulation) arm needs a price anchor — author one",
    },
  ];
  return { checks, blocked: checks.some((c) => c.status === "block") };
}

// ---------------------------------------------------------------------------
// Counter-Intuition Battery (epic #98, build C/3) — the battery form↔spec bridge.
//
// A battery reuses the SAME flat power/randomization knobs the single-outcome form
// carries (mde / alpha / plannedN / reachableN / blockSize / baselineShare /
// hasComprehensionCheck) but authors a `BatteryStudySpec` over the CODE-OWNED
// curated 6 items (`COUNTER_INTUITION_BATTERY_ITEMS_V1`) — the items are the
// template's trust root and are NOT user-editable in v1 (configurator-not-
// generator). The form's `anchorLabel`/`copyStrings` are single-outcome-only and
// ignored on this paradigm. The gate is the REAL `preFlightCheckBattery`, and the
// power figure displayed/auto-filled comes from the exported
// `requiredBatterySampleSize` — the SAME Bonferroni helper the gate's `power`
// check enforces, so the UI can never drift from the validator.
// ---------------------------------------------------------------------------

/**
 * Assemble the typed `BatteryStudySpec` the battery form authors. PURE — no
 * validation here; `preFlightCheckBattery` (which delegates to `parseBatterySpec`)
 * is the one validator. The `items` are the CURATED list verbatim (mapped to fresh
 * objects so the spec owns no shared reference); a battery may only use the
 * template's curated ids and may not override their copy/outcome/trueDirection, so
 * the form carries no item knobs. Per-item allocation mirrors the single-outcome
 * arm split: `baselineShare` (control) / the remainder (treatment).
 */
export function buildBatterySpecFromForm(form: StudioForm): BatteryStudySpec {
  const control = form.baselineShare;
  return {
    templateId: BATTERY_TEMPLATE_ID,
    // The curated items verbatim — the trust root, copied so the spec owns no
    // shared reference (parseBatterySpec requires each id match the canonical item).
    items: COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) => ({ ...i })),
    personaSchema: COUNTER_INTUITION_BATTERY_TEMPLATE_V1.personaSchemaId,
    behaviorSchema: COUNTER_INTUITION_BATTERY_TEMPLATE_V1.behaviorSchemaId,
    randomization: {
      blockSize: form.blockSize,
      // Index-aligned to [control, treatment]; the treatment share is the remainder
      // so the two weights sum to exactly 1 (parseBatterySpec rejects a non-unit sum).
      allocation: [control, round1(1 - control)],
    },
    power: { mde: form.mde, n: form.plannedN, alpha: form.alpha },
    comprehensionRequired: true,
  };
}

/**
 * Run the REAL battery pre-flight gate over a form. Resolves the battery template
 * from the registry and runs `preFlightCheckBattery` — never re-implements a check.
 * An UNKNOWN template id surfaces as a synthetic `template_known` block so the gate
 * stays a single honest `PreFlightResult` (mirrors `runStudioPreFlight`).
 */
export function runBatteryPreFlight(form: StudioForm): PreFlightResult {
  const template = getGameTemplate(form.templateId);
  if (!template) {
    return {
      checks: [
        {
          id: "template_known",
          label: "Template registered",
          status: "block",
          detail: `template "${form.templateId}" is not a registered game template`,
        },
      ],
      blocked: true,
    };
  }
  const spec = buildBatterySpecFromForm(form);
  return preFlightCheckBattery(spec, {
    template,
    reachableN: form.reachableN,
    hasComprehensionCheck: form.hasComprehensionCheck,
  });
}

/**
 * Run the gate for WHATEVER paradigm the form is on — the single dispatch point the
 * builder + the launch handler both call, so the client preview and the server
 * re-run agree per paradigm. Battery → `runBatteryPreFlight`; everything else →
 * the single-outcome `runStudioPreFlight`.
 */
export function runPreFlightForForm(form: StudioForm): PreFlightResult {
  return isBatteryForm(form)
    ? runBatteryPreFlight(form)
    : runStudioPreFlight(form);
}

/**
 * The required TOTAL sample size for the form's CURRENT paradigm, from the SAME
 * core helper the gate's power check enforces — `requiredBatterySampleSize`
 * (Bonferroni-corrected α/k across the curated k items) for a battery, else the
 * single-outcome `requiredSampleSize`. Returned for the studio to DISPLAY next to
 * the power inputs ("needs ≥ N completions") and to drive the "use recommended"
 * auto-fill — the UI never re-derives the math, so the displayed/prefilled target
 * can never diverge from the validator that blocks the launch.
 *
 * SAFE FOR INVALID INPUT (codex P2): the power helpers call `zTwoSided`, which
 * THROWS on an out-of-range alpha an operator can type (e.g. `2` — the alpha input
 * isn't structurally constrained), and the required-N math is meaningless for a
 * non-positive MDE. This runs on EVERY render, so a throw would crash the whole
 * Studio instead of letting the gate report the error. We pre-check the power
 * inputs and return `requiredN: null` (a placeholder the UI shows as "—" with the
 * auto-fill disabled) when they're out of the helpers' valid domain — the gate's
 * `schema_valid` / `power` rows still surface the real blocking reason.
 *
 * `bonferroniK` is the number of items the battery corrects across (the k in α/k),
 * for the display label; `undefined` on the single-outcome path.
 */
export function recommendedSampleSize(form: StudioForm): {
  requiredN: number | null;
  bonferroniK?: number;
} {
  // The exact domain the power helpers (via `zTwoSided`) and the risk-difference
  // MDE require: 0 < alpha < 1, mde > 0 and finite. A value outside this is a gate
  // block, not a UI crash — return a placeholder and let the checklist explain.
  const { alpha, mde } = form;
  const powerInputsValid =
    Number.isFinite(alpha) &&
    alpha > 0 &&
    alpha < 1 &&
    Number.isFinite(mde) &&
    mde > 0;
  if (isBatteryForm(form)) {
    // The Bonferroni family is the SCORED (kind:"ab") items only — preference
    // items test no hypothesis, so they don't enter the correction (this mirrors
    // `requiredBatterySampleSize`'s k exactly, so the placeholder label can't drift
    // from the gate's α/k).
    const k = COUNTER_INTUITION_BATTERY_ITEMS_V1.filter(
      (i) => i.kind === "ab",
    ).length;
    if (!powerInputsValid) return { requiredN: null, bonferroniK: k };
    const { requiredN, k: itemsK } = requiredBatterySampleSize(
      buildBatterySpecFromForm(form),
    );
    return { requiredN, bonferroniK: itemsK };
  }
  if (!powerInputsValid) return { requiredN: null };
  const { requiredN } = requiredSampleSize(buildSpecFromForm(form));
  return { requiredN };
}

/** Round to 1e-9 so `1 - baseline` doesn't carry float dust into the sum check. */
function round1(x: number): number {
  return Math.round(x * 1e9) / 1e9;
}
