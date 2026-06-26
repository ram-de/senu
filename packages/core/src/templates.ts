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
import type { BtcDeal } from "./beatTheClock.js";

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
  /**
   * For a BEAT THE CLOCK template (epic #111): the EXACT curated deal pool the
   * template is the TRUST ROOT for — the cash "deals" (id, name, emoji, value, time
   * cost) the server-side payout is computed from. A `BeatTheClockSpec` validated
   * against this template may only reference these deal ids in its A/B levers
   * (urgency badge / decoy target), since a lever pointing at an id not in the pool
   * would silently no-op at runtime (codex P2). Absent for templates that have no
   * deal pool (Guess the Price, the battery).
   */
  beatTheClockDeals?: BtcDeal[] | undefined;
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
 * The 6 hand-vetted battery items (battery v2 — epic #107 / #108), declared IN
 * CODE (the trust root — content lives here so it is reviewable and version-
 * pinned, never authored at runtime). The set is a DISCRIMINATED UNION on `kind`:
 *
 *   - 4 SCORED items (`kind: "ab"`) — a control-vs-treatment contrast each, with a
 *     hand-vetted NON-null `trueDirection` (the sign the literature predicts). These
 *     are what Sidira's directional sign-check scores.
 *   - 2 FORWARD items (`kind: "preference"`) — single-condition HONEST preference
 *     questions, NO arms, `trueDirection: null`. They test no hypothesis and are
 *     never scored; they are NOT promises of real delivery (the copy is deliberately
 *     plain — payout routing / next-task language are separate operational steps).
 *
 * Copy is plain, concrete, ₹-denominated, and deliberately DEMAND-CUE-FREE (no
 * "most people", "obviously", "you should", …). `en` is AUTHORITATIVE.
 *
 * ⚠️  BILINGUAL `ta` STRINGS ARE DRAFT TRANSLATIONS — every Tamil string below
 *     needs a NATIVE-SPEAKER REVIEW PASS before it is shown to participants (see
 *     the warning on `LocalizedText` in `battery.ts`). They are NOT final copy.
 *
 * The role-named mapping (§11) applies per AB item: `control` === baseline,
 * `treatment` === manipulation.
 */
export const COUNTER_INTUITION_BATTERY_ITEMS_V1: BatteryItem[] = [
  // ── SCORED (kind: "ab") ──────────────────────────────────────────────────
  {
    // Context / asymmetric-dominance decoy: adding a dominated ₹299/1.5GB option
    // shifts share toward the ₹299/2GB target. The manipulation = the decoy's
    // presence. SCORED — treatment_higher.
    kind: "ab",
    id: "decoy_app_plan",
    mechanism: "context_comparison",
    // Setup copy is IDENTICAL across arms — the manipulation lives entirely in the
    // choice SET (treatment adds the dominated decoy), not in the copy.
    controlCopy: {
      en: "You're picking a 28-day mobile recharge. Which one?",
      ta: "நீங்கள் 28 நாள் மொபைல் ரீசார்ஜ் ஒன்றைத் தேர்ந்தெடுக்கிறீர்கள். எது?",
    },
    treatmentCopy: {
      en: "You're picking a 28-day mobile recharge. Which one?",
      ta: "நீங்கள் 28 நாள் மொபைல் ரீசார்ஜ் ஒன்றைத் தேர்ந்தெடுக்கிறீர்கள். எது?",
    },
    // Documentation-level superset (the two real plans the outcome is keyed on).
    choices: [
      {
        label: {
          en: "₹179 — 1 GB/day, unlimited calls",
          ta: "₹179 — தினமும் 1 GB, வரம்பற்ற அழைப்புகள்",
        },
        value: "plan_179",
      },
      {
        label: {
          en: "₹299 — 2 GB/day, unlimited calls",
          ta: "₹299 — தினமும் 2 GB, வரம்பற்ற அழைப்புகள்",
        },
        value: "plan_299_2gb",
      },
    ],
    // CONTROL: only the two real plans — no decoy.
    controlChoices: [
      {
        label: {
          en: "₹179 — 1 GB/day, unlimited calls",
          ta: "₹179 — தினமும் 1 GB, வரம்பற்ற அழைப்புகள்",
        },
        value: "plan_179",
      },
      {
        label: {
          en: "₹299 — 2 GB/day, unlimited calls",
          ta: "₹299 — தினமும் 2 GB, வரம்பற்ற அழைப்புகள்",
        },
        value: "plan_299_2gb",
      },
    ],
    // TREATMENT: adds the dominated ₹299/1.5GB decoy (the manipulation under test).
    treatmentChoices: [
      {
        label: {
          en: "₹179 — 1 GB/day, unlimited calls",
          ta: "₹179 — தினமும் 1 GB, வரம்பற்ற அழைப்புகள்",
        },
        value: "plan_179",
      },
      {
        label: {
          en: "₹299 — 1.5 GB/day, unlimited calls",
          ta: "₹299 — தினமும் 1.5 GB, வரம்பற்ற அழைப்புகள்",
        },
        value: "plan_299_1_5gb",
      },
      {
        label: {
          en: "₹299 — 2 GB/day, unlimited calls",
          ta: "₹299 — தினமும் 2 GB, வரம்பற்ற அழைப்புகள்",
        },
        value: "plan_299_2gb",
      },
    ],
    outcomeField: "chose_target_plan",
    trueDirection: "treatment_higher",
  },
  {
    // Attribute framing: the same snack described as "Contains 10% fat" vs
    // "90% fat-free". Only the NAMKEEN label differs by arm. SCORED — treatment_higher.
    kind: "ab",
    id: "attribute_framing",
    mechanism: "framing",
    // Identical setup copy — only the NAMKEEN label differs by arm (10% fat vs
    // 90% fat-free); the manipulation lives in the choice labels.
    controlCopy: {
      en: "Pick ONE snack to take — you can choose only one.",
      ta: "எடுத்துச் செல்ல ஒரு சிற்றுண்டியைத் தேர்ந்தெடுங்கள் — ஒன்றை மட்டுமே தேர்வு செய்யலாம்.",
    },
    treatmentCopy: {
      en: "Pick ONE snack to take — you can choose only one.",
      ta: "எடுத்துச் செல்ல ஒரு சிற்றுண்டியைத் தேர்ந்தெடுங்கள் — ஒன்றை மட்டுமே தேர்வு செய்யலாம்.",
    },
    choices: [
      {
        label: {
          en: "Roasted namkeen — ₹20",
          ta: "வறுத்த நம்கீன் — ₹20",
        },
        value: "namkeen",
      },
      {
        label: {
          en: "Marie biscuits — ₹20",
          ta: "மரி பிஸ்கட் — ₹20",
        },
        value: "marie",
      },
    ],
    // CONTROL: the namkeen is framed by its fat content ("Contains 10% fat").
    controlChoices: [
      {
        label: {
          en: "Roasted namkeen — ₹20 · Contains 10% fat",
          ta: "வறுத்த நம்கீன் — ₹20 · 10% கொழுப்பு உள்ளது",
        },
        value: "namkeen",
      },
      {
        label: {
          en: "Marie biscuits — ₹20",
          ta: "மரி பிஸ்கட் — ₹20",
        },
        value: "marie",
      },
    ],
    // TREATMENT: the SAME namkeen framed as "90% fat-free" (the manipulation).
    treatmentChoices: [
      {
        label: {
          en: "Roasted namkeen — ₹20 · 90% fat-free",
          ta: "வறுத்த நம்கீன் — ₹20 · 90% கொழுப்பு இல்லாதது",
        },
        value: "namkeen",
      },
      {
        label: {
          en: "Marie biscuits — ₹20",
          ta: "மரி பிஸ்கட் — ₹20",
        },
        value: "marie",
      },
    ],
    outcomeField: "chose_namkeen",
    trueDirection: "treatment_higher",
  },
  {
    // Ratio bias / denominator neglect: the same odds shown as percentages
    // (10% vs 9%) vs frequencies (1/10 vs 9/100). The worse-odds raffle (B = 9%)
    // is chosen more under the frequency framing. SCORED — treatment_higher.
    kind: "ab",
    id: "ratio_bias",
    mechanism: "denominator_neglect",
    // Identical setup copy — the manipulation is the choice FRAMING (percentages
    // vs frequencies), carried in the per-arm choice labels.
    controlCopy: {
      en: "One ₹500 shopping voucher is being raffled. You may enter ONE raffle. Which?",
      ta: "₹500 ஷாப்பிங் வவுச்சர் ஒன்று குலுக்கல் மூலம் வழங்கப்படுகிறது. நீங்கள் ஒரு குலுக்கலில் மட்டுமே சேரலாம். எது?",
    },
    treatmentCopy: {
      en: "One ₹500 shopping voucher is being raffled. You may enter ONE raffle. Which?",
      ta: "₹500 ஷாப்பிங் வவுச்சர் ஒன்று குலுக்கல் மூலம் வழங்கப்படுகிறது. நீங்கள் ஒரு குலுக்கலில் மட்டுமே சேரலாம். எது?",
    },
    choices: [
      { label: { en: "Raffle A", ta: "குலுக்கல் A" }, value: "raffle_a" },
      { label: { en: "Raffle B", ta: "குலுக்கல் B" }, value: "raffle_b" },
    ],
    // CONTROL: percentages.
    controlChoices: [
      {
        label: {
          en: "Raffle A — 10% chance to win",
          ta: "குலுக்கல் A — வெல்ல 10% வாய்ப்பு",
        },
        value: "raffle_a",
      },
      {
        label: {
          en: "Raffle B — 9% chance to win",
          ta: "குலுக்கல் B — வெல்ல 9% வாய்ப்பு",
        },
        value: "raffle_b",
      },
    ],
    // TREATMENT: frequencies (the manipulation under test).
    treatmentChoices: [
      {
        label: {
          en: "Raffle A — 1 winner for every 10 people",
          ta: "குலுக்கல் A — ஒவ்வொரு 10 பேருக்கும் 1 வெற்றியாளர்",
        },
        value: "raffle_a",
      },
      {
        label: {
          en: "Raffle B — 9 winners for every 100 people",
          ta: "குலுக்கல் B — ஒவ்வொரு 100 பேருக்கும் 9 வெற்றியாளர்கள்",
        },
        value: "raffle_b",
      },
    ],
    outcomeField: "chose_worse_odds",
    trueDirection: "treatment_higher",
  },
  {
    // Sunk cost: a FREE ticket (control) vs a ₹200 PAID ticket (treatment) for the
    // same movie on a rainy night. The paid ticket pulls people to go despite not
    // wanting to. SCORED — treatment_higher.
    kind: "ab",
    id: "sunk_cost",
    mechanism: "sunk_cost",
    controlCopy: {
      en: "A friend gave you a free ticket to a movie tonight. Now it's raining and you don't feel like going out. The ticket can't be refunded or given to anyone else. Do you go, or stay home?",
      ta: "இன்று இரவு திரைப்படத்திற்கு ஒரு நண்பர் உங்களுக்கு இலவச டிக்கெட் கொடுத்தார். இப்போது மழை பெய்கிறது, வெளியே செல்ல உங்களுக்கு விருப்பம் இல்லை. டிக்கெட்டை திருப்பிக் கொடுக்கவோ யாருக்கும் கொடுக்கவோ முடியாது. நீங்கள் செல்வீர்களா, வீட்டில் இருப்பீர்களா?",
    },
    treatmentCopy: {
      en: "You paid ₹200 for a ticket to a movie tonight. Now it's raining and you don't feel like going out. The ticket can't be refunded or given to anyone else. Do you go, or stay home?",
      ta: "இன்று இரவு திரைப்படத்திற்கு ஒரு டிக்கெட்டுக்கு நீங்கள் ₹200 செலுத்தினீர்கள். இப்போது மழை பெய்கிறது, வெளியே செல்ல உங்களுக்கு விருப்பம் இல்லை. டிக்கெட்டை திருப்பிக் கொடுக்கவோ யாருக்கும் கொடுக்கவோ முடியாது. நீங்கள் செல்வீர்களா, வீட்டில் இருப்பீர்களா?",
    },
    choices: [
      {
        label: { en: "Go to the movie", ta: "திரைப்படத்திற்குச் செல்" },
        value: "go",
      },
      { label: { en: "Stay home", ta: "வீட்டில் இரு" }, value: "stay" },
    ],
    outcomeField: "chose_go",
    trueDirection: "treatment_higher",
  },
  // ── FORWARD (kind: "preference", trueDirection: null) ────────────────────
  {
    // HONEST preference: how would you like to receive ₹40 you've earned? No arms,
    // no hypothesis. NOT a promise of real delivery — payout routing is a separate
    // operational step, so the copy makes no delivery guarantee.
    kind: "preference",
    id: "payout_format",
    mechanism: "preference",
    copy: {
      en: "You've earned ₹40. How would you like to receive it?",
      ta: "நீங்கள் ₹40 சம்பாதித்துள்ளீர்கள். அதை எப்படிப் பெற விரும்புகிறீர்கள்?",
    },
    choices: [
      {
        label: { en: "To your UPI / bank", ta: "உங்கள் UPI / வங்கிக்கு" },
        value: "upi_bank",
      },
      {
        label: { en: "As a mobile recharge", ta: "மொபைல் ரீசார்ஜ் ஆக" },
        value: "recharge",
      },
    ],
    outcomeField: "chose_recharge",
    trueDirection: null,
  },
  {
    // HONEST preference: which language would you prefer for tasks like this? No
    // arms, no hypothesis, no false next-task-delivery promise.
    kind: "preference",
    id: "language_choice",
    mechanism: "preference",
    copy: {
      en: "For tasks like this, which language would you prefer?",
      ta: "இது போன்ற பணிகளுக்கு, நீங்கள் எந்த மொழியை விரும்புவீர்கள்?",
    },
    choices: [
      { label: { en: "தமிழ் Tamil", ta: "தமிழ் Tamil" }, value: "tamil" },
      { label: { en: "English", ta: "English" }, value: "english" },
    ],
    outcomeField: "chose_tamil",
    trueDirection: null,
  },
];

/**
 * `COUNTER_INTUITION_BATTERY_TEMPLATE_V1` (id `counter_intuition_battery.v2`) —
 * the multi-item battery template (epic #98; v2 item set = epic #107/#108). It runs
 * a SET of independent within-subject items (`COUNTER_INTUITION_BATTERY_ITEMS_V1`):
 * 4 SCORED control-vs-treatment mini-A/Bs + 2 FORWARD preference questions, so
 * Sidira can be sign-checked against counter-intuitive decisions while the forward
 * questions elicit honest preferences (never scored).
 *
 * The `capabilities` envelope describes the per-AB-item two-arm structure
 * (control/treatment, §11). `measures` lists every item's `outcomeField` (the
 * valid per-item outcomes, AB + preference); the persona block is collected
 * pre-battery as covariates. `metric` is `conversion` (each item rolls up to a
 * binary choice rate).
 *
 * VERSIONING (codex P1) — two contracts move at different speeds:
 *   - DATA-BEARING export schema: VERSIONED. The v2 item set projects through the
 *     NEW `counter_intuition_battery.v2` behavior schema; the original
 *     `counter_intuition_battery.v1` schema (+ its frozen item catalog) stays
 *     REGISTERED so any historical v1 completion still exports its structured
 *     per-item blocks instead of silently degrading to a flat behavior block.
 *   - TEMPLATE id: VERSIONED to `counter_intuition_battery.v2` alongside the
 *     behavior schema (D2), so the template id ↔ behaviorSchemaId(…v2) ↔ items are
 *     all coherent. The frozen v1 BEHAVIOR schema + its catalog stay registered for
 *     back-compat export of any historical row — but they are the export path, NOT
 *     this template.
 */
export const COUNTER_INTUITION_BATTERY_TEMPLATE_V1: GameTemplate = {
  id: "counter_intuition_battery.v2",
  name: "Counter-Intuition Battery",
  metric: "conversion",
  // Data-bearing contract IS versioned: the v2 item set projects through the v2
  // behavior schema (`exportEnvelope.ts`); the frozen v1 schema + catalog stay
  // registered for old rows (codex P1). See the versioning note above.
  behaviorSchemaId: "counter_intuition_battery.v2",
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

// ---------------------------------------------------------------------------
// Beat the Clock (epic ram-de/senu#111) — a SINGLE-SESSION timed-deal game.
// ---------------------------------------------------------------------------

/**
 * The curated Beat the Clock DEAL POOL (§8), declared IN CODE — the trust root the
 * server-side payout is computed from (so values are reviewable + version-pinned,
 * never authored at runtime). Ten cash "deals", each costing real in-session TIME
 * to claim; collectively they need far more time than the 2-minute session allows,
 * so a participant cannot claim them all → every claim is a real opportunity-cost
 * decision (fast-cheap vs slow-big). Values are in PAISE (₹9 = 900 paise); time
 * costs in SECONDS. The TOTAL time cost (292s) FAR EXCEEDS the 120s session, so a
 * participant physically cannot claim every deal — the opportunity-cost premise.
 *
 * VERSION V2 — PAYOUT UPLIFT "FROM THE TOP" (Experiment 2 amendment): every deal's
 * `valuePaise` is scaled ≈1.3× off the V1 pool (and rounded to clean figures) to lift
 * the mean realized payout from ≈₹33 to ≈₹43 — more attractive recruiting WITHOUT
 * harming the experiment. The uplift is applied at the TOP (deal values + cap), NEVER
 * by raising the floor: the registered hypothesis is loud → LOWER earnings, so a higher
 * floor would CENSOR the downside (floored players can't show the drop). Raising from
 * the top instead reduces floor-bunching, which OPENS the downside — strictly better
 * for detecting the effect. The clamp window is ₹20–₹80 (floor unchanged at ₹20; cap
 * raised ₹60→₹80 so it binds at roughly the same low rate, not more). `timeCostS` are
 * UNCHANGED, so the total cost still ≫ 120s (premise intact) and — because one constant
 * scales every value — the ₹/second RANK ORDER is preserved, so the H1 value-vs-
 * efficiency structure and the counter-intuitive design are unchanged.
 *
 * The pool spans a steep ₹/second gradient — from `quick` (₹9 / 8s ≈ 113 paise/s) to
 * `family` (₹45 / 90s ≈ 50 paise/s) — so the value-vs-efficiency sort (the H1 lever)
 * is a genuine tradeoff: chasing the big numbers (value sort) earns LESS than
 * optimising the rate (efficiency sort). The ₹/second RANK ORDER is identical to V1
 * (quick > flash > snack > chai > data > lucky > stat > combo > mega > family).
 *
 * ⚠️  BILINGUAL `ta` STRINGS ARE DRAFT TRANSLATIONS — every Tamil string below
 *     needs a NATIVE-SPEAKER REVIEW PASS before it is shown to participants. `en`
 *     is AUTHORITATIVE; absent `ta` falls back to `en` at render. NOT final copy.
 */
export const BEAT_THE_CLOCK_DEALS_V2: BtcDeal[] = [
  {
    id: "quick",
    name: { en: "Quick Grab", ta: "விரைவு பிடி" },
    emoji: "⚡",
    valuePaise: 900,
    timeCostS: 8,
  },
  {
    id: "flash",
    name: { en: "Flash Deal", ta: "ஃபிளாஷ் டீல்" },
    emoji: "✨",
    valuePaise: 1000,
    timeCostS: 10,
  },
  {
    id: "snack",
    name: { en: "Snack Saver", ta: "சிற்றுண்டி சேமிப்பு" },
    emoji: "🍿",
    valuePaise: 1150,
    timeCostS: 12,
  },
  {
    id: "chai",
    name: { en: "Chai + Bun", ta: "சாயா + பன்" },
    emoji: "☕",
    valuePaise: 800,
    timeCostS: 9,
  },
  {
    id: "lucky",
    name: { en: "Lucky Pick", ta: "அதிர்ஷ்ட தேர்வு" },
    emoji: "🎁",
    valuePaise: 1800,
    timeCostS: 22,
  },
  {
    id: "data",
    name: { en: "Data Top-up", ta: "டேட்டா டாப்-அப்" },
    emoji: "📶",
    valuePaise: 1500,
    timeCostS: 18,
  },
  {
    id: "stat",
    name: { en: "Stationery Pack", ta: "எழுதுபொருள் தொகுப்பு" },
    emoji: "✏️",
    valuePaise: 2200,
    timeCostS: 28,
  },
  {
    id: "combo",
    name: { en: "Combo Deal", ta: "காம்போ டீல்" },
    emoji: "🍔",
    valuePaise: 2800,
    timeCostS: 40,
  },
  {
    id: "mega",
    name: { en: "Mega Combo", ta: "மெகா காம்போ" },
    emoji: "🍕",
    valuePaise: 3300,
    timeCostS: 55,
  },
  {
    id: "family",
    name: { en: "Family Pack", ta: "குடும்ப தொகுப்பு" },
    emoji: "🛒",
    valuePaise: 4500,
    timeCostS: 90,
  },
];

/**
 * The pre-registered BAR for the binary sign-companion outcome `earnedAboveBar`
 * (Experiment 2). A completion is `earnedAboveBar` iff its realized clamped payout
 * `payout.payoutPaise >= BTC_EARNED_ABOVE_BAR_PAISE`. The bar is FIXED in code and
 * pre-registered BEFORE data — it is NOT "≥1 claim" (that ceilings at ~100%).
 *
 * ₹43 (4300 paise) is the ≈50/50 SPLIT POINT of the realized-₹ distribution on the
 * V2 pool — re-centred from the V1 ₹30 bar after the payout uplift lifted the mean to
 * ≈₹43. The deterministic non-ceiling sim (`beatTheClockSim.test.ts`) plays a spread
 * of synthetic players against the real `BEAT_THE_CLOCK_DEALS_V2` pool at 120s and
 * shows `earnedAboveBar` splits ≈49% at THIS bar (NOT ~100% like the old "≥1 claim"),
 * which is what makes the binary companion variance-bearing and maximally powered.
 * See `BEAT_THE_CLOCK_EXPERIMENT_2.md` §6 for the bar choice + the sim evidence.
 */
export const BTC_EARNED_ABOVE_BAR_PAISE = 4300;

/**
 * The registered population SD of `earnedPaise` in PAISE, MEASURED by the
 * deterministic non-ceiling sim (`beatTheClockSim.test.ts`) over the real
 * `BEAT_THE_CLOCK_DEALS_V2` pool at 120s: σ ≈ 1864 paise (₹18.64). Rose from the V1
 * ₹12.48 because scaling the deal values up scales the spread up too. This σ feeds the
 * two-sample MEAN power calc (`requiredBeatTheClockMeanSampleSize`) that sizes the
 * Experiment 2 gate on the CONTINUOUS primary. The sim test asserts the live figure
 * stays at this value (so a pool retune can't silently invalidate the power calc).
 * See `BEAT_THE_CLOCK_EXPERIMENT_2.md` §7.
 */
export const BTC_EARNED_PAISE_SD_PAISE = 1864;

/**
 * `BEAT_THE_CLOCK_TEMPLATE_V1` (id `beat_the_clock.v1`) — the single-session
 * timed-deal game template (epic #111; sidira#484). The participant first answers a
 * sealed PERSONA block (collected BEFORE the session, so persona is measured
 * independent of the manipulation), then plays a 2-minute session (#130) over the
 * curated `BEAT_THE_CLOCK_DEALS_V2` pool.
 *
 * THE PRIMARY OUTCOME IS THE CONTINUOUS `earnedPaise` (Experiment 2 fix). The
 * original binary `converted` (`claims.length > 0`) was CEILINGED — clearing the
 * ₹20 floor takes ~3 fast deals in ~30s of a 120s session, so ≈100% of genuine
 * players "convert", leaving no variance for the lever to move (see
 * `BEAT_THE_CLOCK_EXPERIMENT_2.md`). The realized clamped ₹ a player earns
 * (`payout.payoutPaise`, server-derived, arm-invariant) carries real spread, so it
 * is the primary outcome; `earnedAboveBar` (`payoutPaise >= BTC_EARNED_ABOVE_BAR_PAISE`)
 * is the directional sign-binary companion (a fixed pre-registered bar at the ≈50/50
 * split point, NOT "≥1 claim"). The legacy `converted` stays a measure
 * for back-compat but is no longer the primary. The metric is `conversion`.
 *
 * THE A/B LAYER ONLY CHANGES PRESENTATION (§8/§9): the arm re-sorts the feed,
 * badges/decoys a deal, reframes value, or restyles the timer — but the realized ₹
 * is ALWAYS `clamp(sum(claimed valuePaise), payoutBounds)`, arm-INVARIANT (the
 * payout firewall). The role-named binding (§11): `control` IS baseline, `treatment`
 * IS manipulation. `capabilities.beatTheClockDeals` carries the curated pool the
 * spec's levers may reference.
 *
 * SCOPE (#111): this is the template + spec schema only. The runtime, the
 * server-side payout computation, and the behavior/persona EXPORT schemas are LATER
 * tickets (#112–#115) — the `behaviorSchemaId`/`personaSchemaId` named here are the
 * ids those tickets will register; they are NOT yet in the export registry.
 */
export const BEAT_THE_CLOCK_TEMPLATE_V1: GameTemplate = {
  id: "beat_the_clock.v1",
  name: "Beat the Clock",
  metric: "conversion",
  behaviorSchemaId: "beat_the_clock.v1",
  personaSchemaId: "beat_the_clock.persona.v1",
  capabilities: {
    // Two-arm A/B: control (neutral presentation) vs treatment (one lever set).
    maxArms: 2,
    // The role-named arms (§11): control IS baseline, treatment IS manipulation.
    arms: [
      { name: "control", role: "baseline" },
      { name: "treatment", role: "manipulation" },
    ],
    // The TRIAL outcomes a `primaryOutcome` may name (Experiment 2):
    //   - `earnedPaise`     — the CONTINUOUS realized clamped ₹ (the new primary,
    //                         variance-bearing; scored on the signed MEAN difference);
    //   - `converted`       — the LEGACY binary `claims.length > 0` (ceilinged; kept a
    //                         measure for back-compat, never the Exp-2 primary).
    // `earnedAboveBar` is DELIBERATELY NOT a selectable primary (codex P2): it is the
    // continuous primary's binary SIGN-COMPANION — exported as a first-class FIELD and
    // wired as the `binaryOutcomeField` that rides alongside `earnedPaise`, never the
    // standalone declared primary. Listing it here would let the parser accept
    // `primaryOutcome: "earnedAboveBar"`, which the payload/export path does not carry
    // as a primary, so a launched study would analyze the wrong field. Omitted on
    // purpose; it still exports as the companion.
    measures: ["earnedPaise", "converted"],
    // Pre-session persona covariates (collected BEFORE the session) — exported for
    // stratification, never a primary outcome.
    covariates: ["budgetPressure", "shoppingStyle", "riskAppetite"],
    // The curated deal pool the template is the TRUST ROOT for (lever dealIds must
    // reference these).
    //
    // V2 POOL ON THE v1 TEMPLATE ID — DELIBERATE, AND SAFE HERE (codex P1). Re-pointing
    // an existing template id's pool would, in a DEPLOYED system, silently change the
    // payouts of already-launched `beat_the_clock.v1` specs (which persist only
    // templateId+bounds and resolve the pool from here). That risk does NOT apply: Senu
    // is undeployed and NO `beat_the_clock.v1` study has ever launched (Experiment 1
    // never ran; Experiment 2 is founder-gated, nothing deployed). The whole Experiment 2
    // contract — the behavior-schema id, persona pairing, prereg, runtime, export — is
    // built on `beat_the_clock.v1`; forking a v2 *template* id would cascade through all
    // of it for zero real benefit while there are zero persisted specs to protect. The
    // pool itself IS version-bumped (`…DEALS_V1 → …DEALS_V2`) as the trust-root record of
    // the change. If Senu ever ships a `beat_the_clock.v1` study BEFORE this lands, the
    // correct migration is a new template id (or persisting the pool in the spec) — not
    // an in-place re-point.
    beatTheClockDeals: BEAT_THE_CLOCK_DEALS_V2,
  },
};

const DEFAULT_REGISTRY: ReadonlyMap<string, GameTemplate> = new Map([
  [GUESS_THE_PRICE_TEMPLATE_V1.id, GUESS_THE_PRICE_TEMPLATE_V1],
  [
    COUNTER_INTUITION_BATTERY_TEMPLATE_V1.id,
    COUNTER_INTUITION_BATTERY_TEMPLATE_V1,
  ],
  [BEAT_THE_CLOCK_TEMPLATE_V1.id, BEAT_THE_CLOCK_TEMPLATE_V1],
]);

/** Look up a registered game template by id. Returns undefined if unknown —
 * parallels `getBehaviorSchema`; the caller decides whether a miss is fatal. */
export function getGameTemplate(
  id: string,
  registry: ReadonlyMap<string, GameTemplate> = DEFAULT_REGISTRY,
): GameTemplate | undefined {
  return registry.get(id);
}
