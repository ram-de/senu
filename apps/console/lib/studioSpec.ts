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
  getGameTemplate,
  preFlightCheck,
  type PreFlightResult,
  type StudySpec,
} from "@senu/core/studio";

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

/** Round to 1e-9 so `1 - baseline` doesn't carry float dust into the sum check. */
function round1(x: number): number {
  return Math.round(x * 1e9) / 1e9;
}
