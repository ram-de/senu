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
  BEAT_THE_CLOCK_TEMPLATE_V1,
  BEAT_THE_CLOCK_DEALS_V2,
  BTC_DEFAULT_SESSION_DURATION_S,
  BTC_DEFAULT_MIN_PAISE,
  BTC_DEFAULT_MAX_PAISE,
  BTC_EARNED_PAISE_SD_PAISE,
  BTC_NEUTRAL_LEVER,
  getGameTemplate,
  preFlightCheck,
  preFlightCheckBattery,
  preFlightCheckBeatTheClock,
  requiredSampleSize,
  requiredBatterySampleSize,
  requiredBeatTheClockMeanSampleSize,
  beatTheClockEarnedPaiseSdForBounds,
  QUALITY_DIMENSIONS,
  type BatteryStudySpec,
  type BeatTheClockSpec,
  type BtcArm,
  type BtcDeal,
  type BtcLever,
  type PreFlightResult,
  type QualityDimension,
  type StudySpec,
} from "@senu/core/studio";

/** The battery template id — a form on this paradigm builds a `BatteryStudySpec`,
 * not a single-outcome `StudySpec`, and is gated by `preFlightCheckBattery`. */
export const BATTERY_TEMPLATE_ID = COUNTER_INTUITION_BATTERY_TEMPLATE_V1.id;

/** The Beat the Clock template id (epic #111/#115) — a form on this paradigm builds
 * a `BeatTheClockSpec` (timed single-session deal game), gated by
 * `preFlightCheckBeatTheClock`, NOT a `StudySpec`/`BatteryStudySpec`. */
export const BEAT_THE_CLOCK_TEMPLATE_ID = BEAT_THE_CLOCK_TEMPLATE_V1.id;

/** True iff the form's selected paradigm is the Counter-Intuition Battery. The
 * builder, the preview, and the launch handler all branch on this — a battery
 * authors a multi-item spec gated by `preFlightCheckBattery`; everything else is
 * the byte-identical single-outcome path. */
export function isBatteryForm(form: StudioForm): boolean {
  return form.templateId === BATTERY_TEMPLATE_ID;
}

/** True iff the form's selected paradigm is Beat the Clock. The builder, preview,
 * and launch handler branch on this — a Beat-the-Clock form authors a
 * `BeatTheClockSpec` gated by `preFlightCheckBeatTheClock`. */
export function isBtcForm(form: StudioForm): boolean {
  return form.templateId === BEAT_THE_CLOCK_TEMPLATE_ID;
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

  // -------------------------------------------------------------------------
  // Beat the Clock (epic #111/#115) — these knobs are READ ONLY when the form is
  // on the `beat_the_clock.v1` paradigm (`isBtcForm`); they are ignored on the GTP
  // and battery paradigms (exactly as `anchorLabel`/`copyStrings` are BTC-ignored).
  // -------------------------------------------------------------------------
  /** The treatment (manipulation) arm's PRESENTATION lever — the only arm that
   * carries a non-neutral lever; the control arm always runs `BTC_NEUTRAL_LEVER`.
   * A lever NEVER changes the payout (the firewall) — it only changes what the
   * participant SEES. */
  btcTreatmentLever: BtcLever;
  /** The arm-invariant realized-payout floor in PAISE (default ₹20 = 2000). */
  btcMinPaise: number;
  /** The arm-invariant realized-payout cap in PAISE (default ₹80 = 8000, V2 uplift). */
  btcMaxPaise: number;
  /** The session duration in SECONDS (default 120 = 2 minutes, #130). */
  btcSessionDurationS: number;
  /** The curated deal pool. Defaults to `BEAT_THE_CLOCK_DEALS_V2`; the author may
   * edit value/time WITHIN schema bounds, but the values are gated by parse + the
   * pre-flight (the deal pool is the ground truth the server-side payout reads). */
  btcDeals: BtcDeal[];
  /** Beat the Clock's CONTINUOUS primary (`earnedPaise`, Experiment 2) is sized on a
   * two-sample MEAN test, so its MDE is a MEAN DIFFERENCE in PAISE — NOT the shared
   * proportion `mde` (which the single-outcome / battery paradigms use). Default 450
   * (₹4.50, the V2-uplift Experiment 2 MDE). The pre-flight sizes power on this + the
   * registered realized-₹ SD (`BTC_EARNED_PAISE_SD_PAISE`), never the proportion `mde`. */
  btcMeanMdePaise: number;

  // -------------------------------------------------------------------------
  // Quality-as-ELIGIBILITY (issue #115) — applies to EVERY paradigm. The author
  // sets a per-dimension minimum on the respondent quality vector; the launch
  // persists it as a `study_targeting_specs.minimums` row, and `listAvailableTasks`
  // (the §8 v0 task-list filter) uses it to decide who is ELIGIBLE to take the
  // study. Quality determines who is eligible, NEVER a post-hoc rank, and is NEVER
  // a payment authority (`verifyCompletion` remains the sole payment gate).
  // -------------------------------------------------------------------------
  /** The eligibility minimums: each entry requires `mean ≥ θ ∧ nEff ≥ 3` on that
   * quality dimension before a participant is eligible. Empty ⇒ the study gates no
   * one (an un-spec'd study is open to all). */
  eligibilityMinimums: Partial<Record<QualityDimension, number>>;

  // -------------------------------------------------------------------------
  // Allow repeat participants (#121) — applies to EVERY paradigm. DEFAULT FALSE:
  // each participant can complete the study once (the current behaviour). When true,
  // the same participant may play again (e.g. a recurring weekly game); the arm is
  // STICKY per participant so a repeat never contaminates a between-subject A/B. The
  // launch persists it on the study row; the start/reservation + verify paths read it.
  // -------------------------------------------------------------------------
  /** Allow the same participant to complete this study more than once (#121). */
  allowRepeatParticipants: boolean;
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
  // Beat the Clock defaults (read only on the BTC paradigm). The treatment lever
  // opens on a SINGLE non-neutral knob (the loud timer) so a fresh BTC form has a
  // real, gate-passing manipulation contrast vs the neutral control. The author
  // tunes the lever, payout window, session, and deal pool from there.
  btcTreatmentLever: { sortMode: "value", timerStyle: "loud" },
  btcMinPaise: BTC_DEFAULT_MIN_PAISE,
  btcMaxPaise: BTC_DEFAULT_MAX_PAISE,
  btcSessionDurationS: BTC_DEFAULT_SESSION_DURATION_S,
  // The curated pool verbatim (copied so the form owns no shared reference); the
  // author may edit value/time within bounds. Deal copy/id/emoji are template-pinned.
  btcDeals: BEAT_THE_CLOCK_DEALS_V2.map((d) => ({ ...d, name: { ...d.name } })),
  // BTC's continuous-primary mean-difference MDE (paise) — ₹4.50 by default (V2 uplift).
  // The 800 planned N default clears the resulting requiredN (≈540 at the registered σ
  // 1864 / window-adjusted for the ₹20–₹80 default bounds).
  btcMeanMdePaise: 450,
  // No eligibility gate by default — an un-spec'd study is open to all (the
  // operator opts INTO a quality threshold; the absence of one gates no one).
  eligibilityMinimums: {},
  // #121: default OFF — one completion per participant (the current behaviour). The
  // operator opts INTO repeats for a recurring-game study.
  allowRepeatParticipants: false,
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

// ---------------------------------------------------------------------------
// Beat the Clock (epic #111/#115) — the Beat-the-Clock form↔spec bridge.
//
// A Beat-the-Clock form authors a `BeatTheClockSpec` over the CODE-OWNED curated
// deal pool (default `BEAT_THE_CLOCK_DEALS_V2`, editable only within schema bounds
// — the deal pool is the server-side payout's ground truth). The two role-named
// arms are fixed by the template (`control`=baseline, `treatment`=manipulation):
// the control arm ALWAYS runs `BTC_NEUTRAL_LEVER`, and ONLY the treatment arm
// carries the author's lever. A lever is PRESENTATION-ONLY — it can re-sort, badge,
// reframe, restyle, or decoy, but it has no field through which it could move the
// realized payout (the firewall). The flat randomization knobs (alpha / plannedN /
// reachableN / blockSize / baselineShare) apply; the CONTINUOUS primary `earnedPaise`
// (Experiment 2) is sized on its OWN mean-difference MDE (`btcMeanMdePaise`, paise),
// NOT the shared proportion `mde`; `anchorLabel` / `copyStrings` are single-outcome-only
// and ignored here. The gate is the REAL `preFlightCheckBeatTheClock`, and the power
// figure displayed/auto-filled comes from `requiredBeatTheClockMeanSampleSize` (with
// the registered realized-₹ σ) — the SAME helper + σ the gate enforces.
// ---------------------------------------------------------------------------

/**
 * Assemble the typed `BeatTheClockSpec` the Beat-the-Clock form authors. PURE — no
 * validation here; `preFlightCheckBeatTheClock` (which delegates to
 * `safeParseBeatTheClockSpec`) is the one validator, so an out-of-bounds value flows
 * through and is REJECTED by the gate rather than silently fixed.
 *
 * THE LEVER IS PRESENTATION-ONLY (the payout firewall, enforced structurally): the
 * arm carries a `lever` and NOTHING else — there is no payout/deal-value field on a
 * `BtcArm`, so an author CANNOT make an arm change the realized payout or the deal
 * values here. The payout window + deal pool are spec-level (arm-invariant), and the
 * pool the spec carries is the template-pinned (curated, within-bounds-editable) one.
 */
export function buildBeatTheClockSpecFromForm(form: StudioForm): BeatTheClockSpec {
  const baseline = form.baselineShare;
  const arms: BtcArm[] = [
    // control IS baseline — ALWAYS the neutral lever (the author can't author a
    // manipulation onto the control arm; the form has no control-lever knob).
    { name: "control", role: "baseline", lever: { ...BTC_NEUTRAL_LEVER } },
    // treatment IS manipulation — the ONLY arm carrying the author's lever.
    { name: "treatment", role: "manipulation", lever: form.btcTreatmentLever },
  ];
  return {
    templateId: BEAT_THE_CLOCK_TEMPLATE_ID,
    arms,
    personaSchema: BEAT_THE_CLOCK_TEMPLATE_V1.personaSchemaId,
    behaviorSchema: BEAT_THE_CLOCK_TEMPLATE_V1.behaviorSchemaId,
    sessionDurationS: form.btcSessionDurationS,
    payoutBounds: { minPaise: form.btcMinPaise, maxPaise: form.btcMaxPaise },
    randomization: {
      blockSize: form.blockSize,
      // Index-aligned to [control, treatment]; treatment is the remainder so the
      // two weights sum to exactly 1 (parseBeatTheClockSpec rejects a non-unit sum).
      allocation: [baseline, round1(1 - baseline)],
    },
    // CONTINUOUS primary (Experiment 2): the MDE is a MEAN DIFFERENCE in PAISE
    // (`btcMeanMdePaise`), NOT the shared proportion `mde`. The primary is the
    // realized-₹ `earnedPaise` — the variance-bearing outcome the ab_outcome export
    // declares — so the authored spec and the export schema agree (codex P1).
    power: { mde: form.btcMeanMdePaise, n: form.plannedN, alpha: form.alpha },
    primaryOutcome: "earnedPaise",
  };
}

/**
 * Run the REAL Beat-the-Clock pre-flight gate over a form. Resolves the template
 * from the registry and runs `preFlightCheckBeatTheClock` — never re-implements a
 * check. An UNKNOWN template id surfaces as a synthetic `template_known` block so
 * the gate stays a single honest `PreFlightResult` (mirrors `runStudioPreFlight`).
 * The power check BLOCKS launch (it is a hard `block`, never a warning), exactly
 * like the single-outcome and battery paths.
 */
export function runBeatTheClockPreFlight(form: StudioForm): PreFlightResult {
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
  const spec = buildBeatTheClockSpecFromForm(form);
  return preFlightCheckBeatTheClock(spec, {
    template,
    reachableN: form.reachableN,
    hasComprehensionCheck: form.hasComprehensionCheck,
    // The CONTINUOUS primary (`earnedPaise`) is sized on the two-sample MEAN test with
    // the registered realized-₹ SD from the non-ceiling sim (Experiment 2).
    earnedPaiseSd: BTC_EARNED_PAISE_SD_PAISE,
  });
}

/**
 * Run the gate for WHATEVER paradigm the form is on — the single dispatch point the
 * builder + the launch handler both call, so the client preview and the server
 * re-run agree per paradigm. Beat the Clock → `runBeatTheClockPreFlight`; battery →
 * `runBatteryPreFlight`; everything else → the single-outcome `runStudioPreFlight`.
 */
export function runPreFlightForForm(form: StudioForm): PreFlightResult {
  if (isBtcForm(form)) return runBeatTheClockPreFlight(form);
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
  if (isBtcForm(form)) {
    // CONTINUOUS primary `earnedPaise` (Experiment 2) — NO Bonferroni (ONE hypothesis).
    // Sized on the two-sample MEAN test via `requiredBeatTheClockMeanSampleSize` with
    // the registered realized-₹ σ — the SAME helper + σ the BTC power gate enforces, so
    // the displayed/auto-filled target can't drift from what blocks the launch. The MDE
    // here is `btcMeanMdePaise` (a mean difference in paise, NOT the proportion `mde`).
    const meanMdeValid =
      Number.isFinite(alpha) &&
      alpha > 0 &&
      alpha < 1 &&
      Number.isFinite(form.btcMeanMdePaise) &&
      form.btcMeanMdePaise > 0;
    if (!meanMdeValid) return { requiredN: null };
    const btcSpec = buildBeatTheClockSpecFromForm(form);
    // Window-adjusted σ (codex P2) — IDENTICAL to what the gate sizes on, so the
    // displayed/auto-filled requiredN can't drift from what blocks the launch when the
    // operator widens the payout window.
    const sizingSd = beatTheClockEarnedPaiseSdForBounds(
      btcSpec.payoutBounds,
      BTC_EARNED_PAISE_SD_PAISE,
    );
    const { requiredN } = requiredBeatTheClockMeanSampleSize(btcSpec, sizingSd);
    return { requiredN };
  }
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

// ---------------------------------------------------------------------------
// Quality-as-ELIGIBILITY (issue #115) — the form↔targeting-spec bridge.
//
// The author's per-dimension `eligibilityMinimums` become a study's
// `study_targeting_specs.minimums` jsonb body. The launch persists it; the §8 v0
// task-list filter (`listAvailableTasks` → `meetsTargetingMinimums`) then gates who
// is ELIGIBLE to take the study (`mean ≥ θ ∧ nEff ≥ 3` on every required dim).
// Quality determines eligibility, NEVER a post-hoc rank — and NEVER a payment
// authority (`verifyCompletion` stays the sole payment gate). Cleaning here mirrors
// `parseTargetingMinimums`'s defensiveness so a malformed entry degrades to a
// weaker/empty gate, never an invalid persist.
// ---------------------------------------------------------------------------

/** A valid eligibility threshold is a finite number in [0,1] (a quality dimension's
 * Beta mean lives in [0,1]; a θ outside that can never gate or always gates). */
function isValidThreshold(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
}

/**
 * Clean a form's `eligibilityMinimums` into the `minimums` jsonb the targeting spec
 * persists: keep ONLY entries whose key is a real `QualityDimension` AND whose value
 * is a finite threshold in [0,1]. Everything else is dropped (mirrors the read-side
 * `parseTargetingMinimums` so the round-trip is loss-equivalent). An empty result is
 * a no-gate spec (open to all) — a valid, intentional state.
 */
export function buildEligibilityMinimums(
  form: StudioForm,
): Record<string, number> {
  const valid = new Set<string>(QUALITY_DIMENSIONS);
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(form.eligibilityMinimums)) {
    if (!valid.has(key)) continue;
    if (!isValidThreshold(value)) continue;
    out[key] = value;
  }
  return out;
}

/** Round to 1e-9 so `1 - baseline` doesn't carry float dust into the sum check. */
function round1(x: number): number {
  return Math.round(x * 1e9) / 1e9;
}
