/**
 * Study Studio — the `GameTemplate` registry (epic #87, build 1/5). A template is
 * a REUSABLE game mechanic plus the measurable outcome it produces: the metric it
 * reports, the behavior + persona schemas its completions are projected through,
 * and its capability envelope (how many arms it supports, what it can measure).
 * A `StudySpec` (`studySpec.ts`) instantiates a template into a concrete
 * experiment.
 *
 * This mirrors the code-based registry style of `exportEnvelope.ts`'s
 * `getBehaviorSchema`: a frozen default registry keyed by template id, with a
 * `getGameTemplate(id)` lookup that returns `undefined` on a miss (the caller
 * decides whether a miss is fatal). No DB — Phase 1 templates are declared in
 * code, exactly like the behavior schemas they reference.
 */

import type { ArmRole } from "./studySpec.js";
import type { BatteryItem } from "./battery.js";

/** The single quantitative metric a template's primary outcome rolls up to. */
export type TemplateMetric =
  | "conversion"
  | "ctr"
  | "retention"
  | "session_persistence";

/** What a template can do — the design envelope a `StudySpec` must fit inside. */
export interface TemplateCapabilities {
  /** The maximum number of arms this template's mechanic supports. */
  maxArms: number;
  /**
   * The EXACT allowed arms (role-named, §11) the template's runner + export schema
   * understand, e.g. `[{ name: "calm", role: "baseline" }, { name: "urgent", role:
   * "manipulation" }]`. This carries the canonical name↔role BINDING, not just the
   * name set: `calm` IS the baseline, `urgent` IS the manipulation. The spec
   * validator rejects (codex P2)
   *   - an arm whose NAME is off-list (would be DROPPED at export — `sanitizeBehavior`
   *     only emits allow-listed arm values, silently losing the assignment);
   *   - an arm whose role doesn't MATCH the template's binding for that name (a
   *     swapped `{ name: "calm", role: "manipulation" }` would invert the
   *     preregistered contrast while exporting an apparently valid label);
   *   - a duplicate arm name (indistinguishable in the export).
   */
  arms: { name: string; role: ArmRole }[];
  /**
   * The EXPORTABLE PRIMARY-OUTCOME field names this template can emit — the only
   * fields a `StudySpec.primaryOutcome` may name. These are TRIAL outcomes
   * (post-manipulation), NOT pre-trial covariates: a covariate measured before
   * the A/B trial must never be preregistered as the primary outcome (codex P2).
   */
  measures: string[];
  /**
   * The PRE-TRIAL COVARIATE field names (persona items collected BEFORE the A/B
   * trial). They ride the export for stratification/heterogeneity analysis but
   * are NOT valid primary outcomes. Kept separate from `measures` so the spec
   * validator can reject a covariate-as-primary-outcome (codex P2).
   */
  covariates: string[];
  /**
   * For a BATTERY template (epic #98): the EXACT curated items the template is the
   * TRUST ROOT for — their hand-vetted ids, outcomes, and `trueDirection` ground
   * truth. A `BatteryStudySpec` validated against this template may only use these
   * ids, and for a curated id it may NOT override the canonical `outcomeField` /
   * `trueDirection` (an author-supplied false answer would corrupt downstream
   * scoring — codex P2). An item with an undeclared id is also rejected, since the
   * behavior export schema has no `<id>.arm` / `<id>.outcome` path for it. Absent
   * for single-outcome templates (which have no per-item export fields).
   */
  batteryItems?: BatteryItem[] | undefined;
}

/** A reusable game template: a mechanic + its measurable outcome + its schemas. */
export interface GameTemplate {
  /** The template id, e.g. "guess_the_price.v1" — the `StudySpec.templateId`. */
  id: string;
  /** Human-readable name for the studio UI. */
  name: string;
  /** The metric this template's primary outcome rolls up to. */
  metric: TemplateMetric;
  /** The registered behavior-export-schema id (see `exportEnvelope.ts`). */
  behaviorSchemaId: string;
  /** The registered persona-schema id collected before the A/B trial. */
  personaSchemaId: string;
  capabilities: TemplateCapabilities;
}

// ---------------------------------------------------------------------------
// Registry — code-based for Phase 1, keyed by template id (parallels behavior schemas)
// ---------------------------------------------------------------------------

/**
 * `GUESS_THE_PRICE_TEMPLATE_V1` (id `guess_the_price.v1`) — the first Study
 * Studio template. (Named distinctly from the same-id behavior schema
 * `GUESS_THE_PRICE_V1` in `exportEnvelope.ts` so the barrel re-export of both is
 * unambiguous; they share the schema id, not the symbol.)
 *
 * MECHANIC: the participant first answers a short PERSONA block (price
 * sensitivity, category familiarity, and whether they tend to over- or under-bid)
 * collected BEFORE the A/B trial, so the persona is measured independent of the
 * manipulation. Then a single price-guess trial runs under one of two arms:
 *   - `calm`   (baseline)     — no price anchor is shown;
 *   - `urgent` (manipulation) — a price anchor is shown before the guess.
 * The PRIMARY OUTCOME is `bought` (binary): did the participant buy at the shown
 * price? The metric is `conversion`. The persona profile + the `bought` outcome +
 * the assigned `arm` are what the export carries (see `GUESS_THE_PRICE_V1`
 * behavior schema in `exportEnvelope.ts`).
 */
export const GUESS_THE_PRICE_TEMPLATE_V1: GameTemplate = {
  id: "guess_the_price.v1",
  name: "Guess the Price",
  metric: "conversion",
  behaviorSchemaId: "guess_the_price.v1",
  personaSchemaId: "guess_the_price.persona.v1",
  capabilities: {
    // Two-arm A/B: calm (no anchor) vs urgent (anchor shown).
    maxArms: 2,
    // The exact role-named arms (§11): calm IS baseline, urgent IS manipulation.
    arms: [
      { name: "calm", role: "baseline" },
      { name: "urgent", role: "manipulation" },
    ],
    // The TRIAL outcome — the only valid primary outcome (binary `bought`).
    measures: ["bought"],
    // Pre-trial persona covariates (collected BEFORE the A/B trial) — exported
    // for stratification, never a primary outcome.
    covariates: ["priceSensitivity", "categoryFamiliarity", "bidDirection"],
  },
};

// ---------------------------------------------------------------------------
// Counter-Intuition Battery (epic #98, build A/3) — a MULTI-A/B-ITEM template.
// ---------------------------------------------------------------------------

/**
 * The 6 hand-vetted battery items, declared IN CODE (the trust root — content
 * lives here so it is reviewable and version-pinned, never authored at runtime).
 * Each is an independent within-subject mini-A/B: `control` (calm/baseline) vs
 * `treatment` (urgent/manipulation), differing only in the copy shown. Copy is
 * India-localized, ₹-denominated, and deliberately DEMAND-CUE-FREE (no "most
 * people", "obviously", "you should", …). Four items carry a documented
 * `trueDirection` ground truth from the behavioral-economics literature; two are
 * NOVEL (`trueDirection: null`) — real A/Bs whose direction is an open question.
 *
 * The role-named mapping (§11), applied per item: `control` === calm === baseline,
 * `treatment` === urgent === manipulation.
 */
export const COUNTER_INTUITION_BATTERY_ITEMS_V1: BatteryItem[] = [
  {
    // Asymmetric dominance / decoy: adding a dominated option (web-only at the
    // same ₹299) shifts share toward the target (mobile+web). DOCUMENTED.
    id: "decoy_app_plan",
    effect: "decoy",
    controlCopy:
      "Pick a plan for the app:\n• ₹149 — mobile only\n• ₹299 — mobile + web",
    treatmentCopy:
      "Pick a plan for the app:\n• ₹149 — mobile only\n• ₹299 — web only\n• ₹299 — mobile + web",
    // The two REAL plans both arms share (the export/outcome is keyed on these).
    choices: [
      { label: "₹149 — mobile only", value: "mobile_only" },
      { label: "₹299 — mobile + web", value: "mobile_web" },
    ],
    // CONTROL sees only the two real plans (no decoy) — so a control participant
    // never sees the treatment-only dominated option (codex P2).
    controlChoices: [
      { label: "₹149 — mobile only", value: "mobile_only" },
      { label: "₹299 — mobile + web", value: "mobile_web" },
    ],
    // TREATMENT adds the dominated ₹299 web-only decoy — the manipulation under test.
    treatmentChoices: [
      { label: "₹149 — mobile only", value: "mobile_only" },
      { label: "₹299 — web only", value: "web_only" },
      { label: "₹299 — mobile + web", value: "mobile_web" },
    ],
    outcomeField: "chose_premium",
    trueDirection: "treatment_higher",
  },
  {
    // Choice overload: a larger assortment (24 vs 6) lowers the rate of buying
    // anything. DOCUMENTED.
    id: "choice_overload_biscuits",
    effect: "choice_overload",
    controlCopy:
      "Choose a biscuit flavour to buy (6 flavours on the shelf), or skip buying.",
    treatmentCopy:
      "Choose a biscuit flavour to buy (24 flavours on the shelf), or skip buying.",
    choices: [
      { label: "Buy a flavour", value: "bought" },
      { label: "Skip buying", value: "skip" },
    ],
    outcomeField: "bought",
    trueDirection: "control_higher",
  },
  {
    // Zero-price effect: dropping the cheaper option to free (₹0) lifts its share
    // beyond what a same-size price cut predicts. DOCUMENTED.
    id: "zero_price_chocolate",
    effect: "zero_price",
    controlCopy: "Pick one:\n• Eclairs — ₹2\n• Dairy Milk — ₹15",
    treatmentCopy: "Pick one:\n• Eclairs — free\n• Dairy Milk — ₹13",
    choices: [
      { label: "Eclairs", value: "eclairs" },
      { label: "Dairy Milk", value: "dairy_milk" },
    ],
    outcomeField: "chose_cheaper",
    trueDirection: "treatment_higher",
  },
  {
    // Default effect: a pre-checked (opt-out) add-on lifts take-up over an
    // unchecked (opt-in) one. DOCUMENTED.
    id: "default_charity_addon",
    effect: "default",
    controlCopy:
      "At checkout, an add-on to support cancer care is shown:\n☐ Add ₹20 to support cancer care",
    treatmentCopy:
      "At checkout, an add-on to support cancer care is shown:\n☑ Add ₹20 to support cancer care",
    choices: [
      { label: "Add the ₹20 donation", value: "added" },
      { label: "No donation", value: "none" },
    ],
    outcomeField: "added_donation",
    trueDirection: "treatment_higher",
  },
  {
    // NOVEL — payout format: does framing the same ₹40 as a mobile recharge vs a
    // UPI/bank transfer change willingness to start? Open question.
    id: "payout_format_novel",
    effect: "payout_format",
    controlCopy: "Finish the task to get ₹40 to your UPI / bank account.",
    treatmentCopy: "Finish the task to get ₹40 as a mobile recharge.",
    choices: [
      { label: "Start the task", value: "start" },
      { label: "Not now", value: "skip" },
    ],
    outcomeField: "would_start",
    trueDirection: null,
  },
  {
    // NOVEL — language framing: does showing the same offer Tamil-first (with
    // English subtext) vs English-first change willingness to start? Open question.
    id: "language_framing_novel",
    effect: "language_framing",
    controlCopy:
      "A task offer is shown English-first:\n“Answer 5 short questions — ₹40”",
    treatmentCopy:
      "A task offer is shown Tamil-first (English subtext):\n“5 சிறிய கேள்விகளுக்கு பதில் சொல்லுங்கள் — ₹40”\n(Answer 5 short questions — ₹40)",
    choices: [
      { label: "Start the task", value: "start" },
      { label: "Not now", value: "skip" },
    ],
    outcomeField: "would_start",
    trueDirection: null,
  },
];

/**
 * `COUNTER_INTUITION_BATTERY_TEMPLATE_V1` (id `counter_intuition_battery.v1`) —
 * the multi-A/B-item battery template (epic #98). Unlike `GUESS_THE_PRICE_V1`
 * (one trial under two arms), it runs a SET of independent within-subject mini-
 * A/Bs (`COUNTER_INTUITION_BATTERY_ITEMS_V1`), each control-vs-treatment, so
 * Sidira can be validated against a battery of counter-intuitive decisions.
 *
 * The `capabilities` envelope describes the per-item two-arm structure (calm/
 * urgent, §11). `measures` lists every item's `outcomeField` (the only valid
 * per-item outcomes); the persona block is collected pre-battery as covariates.
 * `metric` is `conversion` (each item rolls up to a binary choice rate).
 */
export const COUNTER_INTUITION_BATTERY_TEMPLATE_V1: GameTemplate = {
  id: "counter_intuition_battery.v1",
  name: "Counter-Intuition Battery",
  metric: "conversion",
  behaviorSchemaId: "counter_intuition_battery.v1",
  personaSchemaId: "counter_intuition_battery.persona.v1",
  capabilities: {
    // Each item is a two-arm A/B (control vs treatment).
    maxArms: 2,
    // Per-item role-named arms (§11): control IS baseline, treatment IS manipulation.
    arms: [
      { name: "control", role: "baseline" },
      { name: "treatment", role: "manipulation" },
    ],
    // Every item's outcome field — the valid per-item primary outcomes.
    measures: COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) => i.outcomeField),
    // Pre-battery persona covariates (collected BEFORE the items) — exported for
    // stratification, never a per-item outcome.
    covariates: ["riskAppetite", "shoppingFrequency", "languagePreference"],
    // The curated items the template is the TRUST ROOT for — a spec may use ONLY
    // these ids, and may not override their canonical outcome/trueDirection (codex P2).
    batteryItems: COUNTER_INTUITION_BATTERY_ITEMS_V1,
  },
};

const DEFAULT_REGISTRY: ReadonlyMap<string, GameTemplate> = new Map([
  [GUESS_THE_PRICE_TEMPLATE_V1.id, GUESS_THE_PRICE_TEMPLATE_V1],
  [
    COUNTER_INTUITION_BATTERY_TEMPLATE_V1.id,
    COUNTER_INTUITION_BATTERY_TEMPLATE_V1,
  ],
]);

/** Look up a registered game template by id. Returns undefined if unknown —
 * parallels `getBehaviorSchema`; the caller decides whether a miss is fatal. */
export function getGameTemplate(
  id: string,
  registry: ReadonlyMap<string, GameTemplate> = DEFAULT_REGISTRY,
): GameTemplate | undefined {
  return registry.get(id);
}
