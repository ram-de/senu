/**
 * Beat the Clock — the typed `BeatTheClockSpec`, the design-of-experiments
 * contract for the single-session timed-deal game (epic ram-de/senu#111;
 * sidira#484). A `StudySpec` (`studySpec.ts`) authors a single price-guess A/B; a
 * `BatteryStudySpec` (`battery.ts`) authors a SET of mini-A/Bs; a
 * `BeatTheClockSpec` authors ONE 5-minute timed session over a pool of cash
 * "deals" that each cost real in-session TIME to claim. The deals collectively
 * need far more time than the session allows, so the participant cannot claim them
 * all → every claim is a real opportunity-cost decision (fast-cheap vs slow-big).
 *
 * THE A/B LAYER ONLY CHANGES PRESENTATION, NEVER THE PAYOUT. The arm is
 * server-assigned, blinded, sticky; both arms pay the SAME in expectation (the
 * payout firewall — §9 of the design). An arm may re-sort the feed, add an urgency
 * badge, reframe a deal's value, restyle the timer, or inject a dominated decoy —
 * but the realized ₹ a participant earns is ALWAYS `sum(claimed deal values)`
 * clamped to `[payoutBounds.minPaise, payoutBounds.maxPaise]`, computed
 * server-side from the deal pool, INDEPENDENT of the arm. This module is the SPEC
 * + SCHEMA + VALIDATION only; the runtime, the payout computation, and the export
 * schema are LATER tickets (#112–#115) and are deliberately absent here.
 *
 * THE ROLE-NAMED-ARMS RULE (locked Senu↔Sidira calibration contract §11): every
 * arm is named by its experimental ROLE binding — `control` is the `baseline` arm,
 * `treatment` is the `manipulation` arm. `parseBeatTheClockSpec` enforces the
 * design floor that makes a result interpretable: at least one `baseline` arm AND
 * at least one `manipulation` arm.
 *
 * This is a PURE spec validator (no DB, no IO). It mirrors the registry/parse
 * discipline of `studySpec.ts` / `battery.ts`: untrusted `unknown` in, a typed
 * value or a loud, field-scoped error out — never a half-valid object. Validation
 * is zod-backed with a thin custom layer for the cross-field design rules zod
 * can't express structurally.
 *
 * It is ADDED ALONGSIDE the single-outcome and battery paths — `StudySpec` /
 * `parseStudySpec` and `BatteryStudySpec` / `parseBatterySpec` are untouched.
 */

import { z } from "zod";
import type { ArmRole, StudyRandomization, StudyPower } from "./studySpec.js";
import type { GameTemplate } from "./templates.js";

/** A bilingual participant-facing string. `en` is AUTHORITATIVE; `ta` is an
 * OPTIONAL DRAFT Tamil translation (needs a native-speaker review pass before it
 * is shown — same warning as `LocalizedText` in `battery.ts`). Re-declared here
 * rather than imported from `battery.ts` so the deal pool does not couple Beat the
 * Clock to the battery module (they evolve independently). */
export interface BtcLocalizedText {
  /** Authoritative English copy. */
  en: string;
  /** DRAFT Tamil translation — needs native-speaker review. */
  ta?: string | undefined;
}

/**
 * One cash "deal" in the feed. Its `valuePaise` is the ₹ a participant earns by
 * claiming it (in paise, integer ≥ 0); its `timeCostS` is the real in-session
 * seconds the claim countdown costs (integer ≥ 1 — a free claim is not a real
 * opportunity cost). The deal pool is the GROUND TRUTH the server-side payout is
 * computed from, so values are pinned in code (the template, below), never authored
 * at runtime.
 */
export interface BtcDeal {
  /** Stable deal id, unique within the pool (e.g. `data`). */
  id: string;
  /** Bilingual deal name (`en` authoritative). */
  name: BtcLocalizedText;
  /** The display emoji for the card. */
  emoji: string;
  /** The ₹ value earned by claiming this deal, in PAISE (integer ≥ 0). */
  valuePaise: number;
  /** The real in-session SECONDS the claim countdown costs (integer ≥ 1). */
  timeCostS: number;
}

/**
 * The realized-payout bounds, in PAISE. `minPaise` is the GUARANTEED FLOOR (paid
 * even on near-zero play); `maxPaise` is the CAP (a near-optimal session can't
 * exceed it). The realized payout is `clamp(sum(claimed valuePaise), min, max)` —
 * arm-INVARIANT (the payout firewall). Defaults are ₹20 / ₹80 (2000 / 8000 paise).
 */
export interface BtcPayoutBounds {
  /** Guaranteed payout floor in paise (integer ≥ 0). */
  minPaise: number;
  /** Payout cap in paise (integer > minPaise). */
  maxPaise: number;
}

/**
 * One A/B LEVER an experiment may set — the PRESENTATION knob that differs between
 * the `control` (baseline) and `treatment` (manipulation) arm. Exactly the five
 * locked levers (§8): two EASY sanity-checks (urgency badge, savings framing) +
 * three HARD high-signal tests (value-vs-efficiency sort, calm-vs-loud timer,
 * decoy). A lever NEVER changes the realized payout (the firewall) — it only
 * changes what the participant SEES. The arm carries this object in its
 * `params.lever`; the baseline arm carries the neutral default.
 */
export interface BtcLever {
  /**
   * Feed sort order. `value` sorts by ₹ value descending (chase big numbers);
   * `efficiency` sorts by ₹-per-second (optimise the rate). The H1 hard lever.
   */
  sortMode: "value" | "efficiency";
  /** Countdown timer style. `calm` is the neutral baseline; `loud` is a large,
   * pulsing, red "Hurry!" timer (the H2 hard lever). */
  timerStyle: "calm" | "loud";
  /** The E2 EASY lever: show a "Save ₹X" pill + enlarged ₹ value on every card.
   * Absent / false ⇒ neutral. */
  savingsFraming?: boolean | undefined;
  /** The E1 EASY lever: pin a "🔥 Almost gone" urgency badge to one deal and float
   * it to the top. Names the targeted deal + the (bilingual) badge label. Absent ⇒
   * no badge. The `dealId` MUST be a deal in the pool (validated by parse). */
  urgencyBadge?: { dealId: string; label: BtcLocalizedText } | undefined;
  /** The H3 HARD lever: inject a dominated decoy beside a target deal (attraction
   * effect). When `enabled`, the `targetDealId` MUST be a deal in the pool. Absent
   * / `enabled:false` ⇒ no decoy. */
  decoy?: { enabled: boolean; targetDealId: string } | undefined;
}

/** One experimental arm: a role-named condition plus its Beat-the-Clock lever. */
export interface BtcArm {
  /** The role-name: `control` (baseline) / `treatment` (manipulation), §11. */
  name: string;
  role: ArmRole;
  /** The presentation lever this arm runs under (the manipulation lives here). */
  lever: BtcLever;
}

/** The neutral baseline lever (no manipulation): value sort, calm timer, no badge,
 * no savings framing, no decoy. A `control` arm should carry this; the validator
 * does not force it, but the pre-flight manipulation check compares against it. */
export const BTC_NEUTRAL_LEVER: BtcLever = {
  sortMode: "value",
  timerStyle: "calm",
};

/**
 * Normalize a lever to its EFFECTIVE presentation — what a participant would
 * actually SEE — so a no-op optional field can't masquerade as a manipulation
 * (codex P1). `savingsFraming: false`, a `decoy: { enabled: false }`, and an absent
 * badge are all DROPPED; an enabled decoy keeps only its target. Two levers that
 * normalize EQUAL render identically, so the manipulation check can compare the
 * normalized forms instead of the raw (structurally-different-but-identical-looking)
 * objects. Pure; returns a canonical plain object.
 */
export function effectiveLever(lever: BtcLever): {
  sortMode: BtcLever["sortMode"];
  timerStyle: BtcLever["timerStyle"];
  savingsFraming: boolean;
  urgencyBadge?: { dealId: string; label: BtcLocalizedText };
  decoy?: { targetDealId: string };
} {
  const out: ReturnType<typeof effectiveLever> = {
    sortMode: lever.sortMode,
    timerStyle: lever.timerStyle,
    // A falsy/absent savingsFraming is the SAME effective state: no pill.
    savingsFraming: lever.savingsFraming === true,
  };
  if (lever.urgencyBadge) out.urgencyBadge = lever.urgencyBadge;
  // A decoy contributes ONLY when enabled; a disabled decoy is the neutral state.
  if (lever.decoy?.enabled === true) {
    out.decoy = { targetDealId: lever.decoy.targetDealId };
  }
  return out;
}

/** The full authored Beat the Clock specification (epic #111). */
export interface BeatTheClockSpec {
  /** The Beat-the-Clock `GameTemplate` id this study instantiates. */
  templateId: string;
  /** The experimental arms — at least one `baseline` and one `manipulation`. */
  arms: BtcArm[];
  /** The registered persona-schema id collected before the session. */
  personaSchema: string;
  /** The registered behavior-export-schema id the completion is projected through. */
  behaviorSchema: string;
  /** The session duration in SECONDS (default 120 = 2 minutes, #130). */
  sessionDurationS: number;
  /** The arm-invariant realized-payout bounds in paise (default ₹20 / ₹80). */
  payoutBounds: BtcPayoutBounds;
  randomization: StudyRandomization;
  power: StudyPower;
  /** The primary outcome field name the analysis is pre-registered on. */
  primaryOutcome: string;
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

/** Default session duration: 2 minutes (#130). Retuned from the original 5 minutes
 * (300s) so the payout range is HONESTLY reachable against the curated
 * `BEAT_THE_CLOCK_DEALS_V2` pool: at 120s the floor is guaranteed, casual play lands
 * mid-range, and a near-optimal session just reaches the cap. Stays well under
 * `BTC_MAX_SESSION_DURATION_S` (3600). */
export const BTC_DEFAULT_SESSION_DURATION_S = 120;
/** Default guaranteed floor: ₹20 (§8). UNCHANGED across the V2 payout uplift — the
 * uplift is applied "from the top" (deal values + cap), never by raising the floor,
 * so the loud→lower-earnings downside is never censored by floor-bunching. */
export const BTC_DEFAULT_MIN_PAISE = 2000;
/** Default payout cap: ₹80 (§8). Raised ₹60→₹80 with the V2 pool uplift so the cap
 * binds at roughly the SAME low rate (~5%) as before — raising deal values without
 * raising the cap would re-introduce a top-ceiling and bunch mass at the cap. */
export const BTC_DEFAULT_MAX_PAISE = 8000;
/** Sane absolute ceiling on `payoutBounds.maxPaise` so a typo can't author an
 * unbounded payout (₹10,000 = 1,000,000 paise — well above the ₹80 design cap, but
 * a hard backstop the validator enforces, codex defensive). */
export const BTC_MAX_PAYOUT_CEILING_PAISE = 1_000_000;
/** Sane absolute ceiling on `sessionDurationS` (1 hour) — a backstop against an
 * authored session that would never realistically run. */
export const BTC_MAX_SESSION_DURATION_S = 3600;

// ---------------------------------------------------------------------------
// Validation — untrusted `unknown` → typed BeatTheClockSpec, or a loud thrown error
// ---------------------------------------------------------------------------

/** Float tolerance for the "allocation sums to 1" check (rounding-safe). */
const ALLOCATION_SUM_TOLERANCE = 1e-9;

const armRoleSchema = z.enum(["baseline", "manipulation"]);

const localizedTextSchema = z.object({
  en: z.string().min(1),
  ta: z.string().min(1).optional(),
});

const dealSchema = z.object({
  id: z.string().min(1),
  name: localizedTextSchema,
  emoji: z.string().min(1),
  // Paise are integral; a deal may be worth 0 (a free filler), but never negative.
  valuePaise: z.number().int().nonnegative(),
  // A claim ALWAYS costs real time (≥ 1s) — a zero-cost claim is not an
  // opportunity cost, which breaks the whole mechanic.
  timeCostS: z.number().int().positive(),
});

const leverSchema = z.object({
  sortMode: z.enum(["value", "efficiency"]),
  timerStyle: z.enum(["calm", "loud"]),
  savingsFraming: z.boolean().optional(),
  urgencyBadge: z
    .object({
      dealId: z.string().min(1),
      label: localizedTextSchema,
    })
    .optional(),
  decoy: z
    .object({
      enabled: z.boolean(),
      targetDealId: z.string().min(1),
    })
    .optional(),
});

const armSchema = z.object({
  name: z.string().min(1),
  role: armRoleSchema,
  lever: leverSchema,
});

const payoutBoundsSchema = z.object({
  minPaise: z.number().int().nonnegative(),
  maxPaise: z.number().int().positive(),
});

const randomizationSchema = z.object({
  blockSize: z.number().int().positive(),
  // Every weight strictly positive (a zero-weighted arm never runs — codex P2).
  allocation: z.array(z.number().finite().positive()).min(1),
});

const powerSchema = z.object({
  mde: z.number().finite().positive(),
  n: z.number().int().positive(),
  alpha: z.number().gt(0).lt(1),
});

const beatTheClockSpecSchema = z.object({
  templateId: z.string().min(1),
  arms: z.array(armSchema).min(1),
  personaSchema: z.string().min(1),
  behaviorSchema: z.string().min(1),
  sessionDurationS: z.number().int().positive().max(BTC_MAX_SESSION_DURATION_S),
  payoutBounds: payoutBoundsSchema,
  randomization: randomizationSchema,
  power: powerSchema,
  primaryOutcome: z.string().min(1),
});

/** Raised when `parseBeatTheClockSpec` rejects off-schema or design-invalid input. */
export class BeatTheClockSpecError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`invalid BeatTheClockSpec: ${issues.join("; ")}`);
    this.name = "BeatTheClockSpecError";
    this.issues = issues;
  }
}

/**
 * The OPTIONAL template envelope a spec is checked against (mirrors
 * `StudySpecTemplate`). When the resolved Beat-the-Clock `GameTemplate` is passed,
 * `parseBeatTheClockSpec` enforces that the spec FITS the template it
 * instantiates: schema ids match, arm count ≤ `maxArms`, each arm's NAME+ROLE
 * matches the template's canonical binding, names are unique, `primaryOutcome` is a
 * template measure, and every lever `dealId` references a deal the template's pool
 * declares. Pass `getGameTemplate(spec.templateId)`; omit it to skip this layer.
 */
export type BeatTheClockSpecTemplate = Pick<
  GameTemplate,
  "id" | "behaviorSchemaId" | "personaSchemaId" | "capabilities"
>;

/** Collect (never throw) the cross-field design-rule violations. */
function designIssuesFor(spec: BeatTheClockSpec): string[] {
  const issues: string[] = [];

  // CONTRAST: the role-named floor (§11) — there must be something to measure.
  const hasBaseline = spec.arms.some((a) => a.role === "baseline");
  const hasManipulation = spec.arms.some((a) => a.role === "manipulation");
  if (!hasBaseline) {
    issues.push("arms: at least one arm must have role 'baseline'");
  }
  if (!hasManipulation) {
    issues.push("arms: at least one arm must have role 'manipulation'");
  }

  // PAYOUT BOUNDS: min < max, within the sane ceiling. The realized payout is
  // clamped to this window; min ≥ max would collapse it (everyone gets the same
  // flat amount, removing the choice→money stake), and an unbounded max risks an
  // authoring typo paying out far beyond the design cap (codex defensive).
  const { minPaise, maxPaise } = spec.payoutBounds;
  if (minPaise >= maxPaise) {
    issues.push(
      `payoutBounds: minPaise (${minPaise}) must be strictly less than maxPaise (${maxPaise})`,
    );
  }
  if (maxPaise > BTC_MAX_PAYOUT_CEILING_PAISE) {
    issues.push(
      `payoutBounds: maxPaise (${maxPaise}) exceeds the sane ceiling (${BTC_MAX_PAYOUT_CEILING_PAISE} paise)`,
    );
  }

  // ALLOCATION shape: one weight per arm.
  const { allocation, blockSize } = spec.randomization;
  if (allocation.length !== spec.arms.length) {
    issues.push(
      `randomization.allocation: length (${allocation.length}) must equal arm count (${spec.arms.length})`,
    );
  } else {
    const sum = allocation.reduce((acc, w) => acc + w, 0);
    if (Math.abs(sum - 1) > ALLOCATION_SUM_TOLERANCE) {
      issues.push(
        `randomization.allocation: weights must sum to 1 (got ${sum})`,
      );
    } else {
      // FIXED-BLOCK realizability: every blockSize × weight must round to a
      // POSITIVE INTEGER, and the rounded counts must total exactly blockSize
      // (same rule as studySpec.ts — a never-running or fractional arm is rejected).
      const counts = allocation.map((w, i) => ({ w, i, count: blockSize * w }));
      const bad = counts.filter(
        ({ count }) =>
          Math.abs(count - Math.round(count)) > ALLOCATION_SUM_TOLERANCE ||
          Math.round(count) < 1,
      );
      if (bad.length > 0) {
        issues.push(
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
          issues.push(
            `randomization.allocation: rounded per-arm counts sum to ${totalRounded}, must equal blockSize (${blockSize})`,
          );
        }
      }
    }
  }

  return issues;
}

/** Apply the template's capability envelope; collect (never throw) violations. */
function templateIssues(
  spec: BeatTheClockSpec,
  template: BeatTheClockSpecTemplate,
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
  if (spec.arms.length > template.capabilities.maxArms) {
    issues.push(
      `arms: ${spec.arms.length} arms exceed the template's maxArms (${template.capabilities.maxArms})`,
    );
  }

  // Arm NAME + ROLE must match the template's canonical binding (same contract as
  // studySpec.ts): an off-list name would be dropped at export, a swapped role
  // would invert the contrast, a duplicate is indistinguishable.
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

  // PRIMARY OUTCOME must be a template TRIAL measure.
  if (!template.capabilities.measures.includes(spec.primaryOutcome)) {
    issues.push(
      `primaryOutcome: "${spec.primaryOutcome}" is not a measure of template "${template.id}" (${template.capabilities.measures.join(", ")})`,
    );
  }

  // LEVER DEAL REFERENCES must point at a deal the template's pool declares — a
  // lever badging/decoying an id not in the pool would silently no-op at runtime,
  // hiding a broken manipulation (codex P2). The pool is the template trust root.
  const pool = template.capabilities.beatTheClockDeals;
  if (!pool) {
    issues.push(
      `templateId: template "${template.id}" is not a Beat the Clock template (it declares no deal pool)`,
    );
  } else {
    // OPPORTUNITY-COST INVARIANT (codex P1): the pool must collectively cost MORE
    // time than the session allows, so a participant physically cannot claim every
    // deal — that scarcity is what makes each claim a real tradeoff. A pool that
    // fits inside the session breaks the whole mechanic while still parsing.
    const totalTimeS = pool.reduce((s, d) => s + d.timeCostS, 0);
    if (totalTimeS <= spec.sessionDurationS) {
      issues.push(
        `sessionDurationS: the deal pool's total time cost (${totalTimeS}s) must EXCEED the session duration (${spec.sessionDurationS}s) — otherwise every deal is claimable and there is no opportunity cost`,
      );
    }

    const dealIds = new Set(pool.map((d) => d.id));
    for (const arm of spec.arms) {
      const badgeId = arm.lever.urgencyBadge?.dealId;
      if (badgeId !== undefined && !dealIds.has(badgeId)) {
        issues.push(
          `arms.${arm.name}.lever.urgencyBadge.dealId "${badgeId}" is not a deal in template "${template.id}" (${[...dealIds].join(", ")})`,
        );
      }
      const decoy = arm.lever.decoy;
      if (
        decoy?.enabled === true &&
        !dealIds.has(decoy.targetDealId)
      ) {
        issues.push(
          `arms.${arm.name}.lever.decoy.targetDealId "${decoy.targetDealId}" is not a deal in template "${template.id}" (${[...dealIds].join(", ")})`,
        );
      }
    }
  }

  return issues;
}

/**
 * Validate untrusted input into a typed `BeatTheClockSpec`, or throw
 * `BeatTheClockSpecError`.
 *
 * Three layers, mirroring `studySpec.ts`'s "typed value or loud error" discipline:
 *   1. STRUCTURE (zod): every field present + well-typed — arms with a role-name +
 *      a lever, integral non-negative paise, positive integral time, a bounded
 *      session, a well-formed payout window, allocation/power well-formed.
 *   2. DESIGN RULES (cross-field): a CONTRAST (≥1 baseline AND ≥1 manipulation);
 *      `payoutBounds.minPaise < maxPaise` within the sane ceiling;
 *      `allocation.length === arms.length`, weights SUM TO 1, fixed-block realizable.
 *   3. TEMPLATE ENVELOPE (only when a `template` is passed): schema ids match, arm
 *      count ≤ maxArms, each arm's NAME+ROLE matches the canonical binding (unique
 *      names), `primaryOutcome` is a template measure, and every lever `dealId`
 *      references a deal the template's pool declares.
 *
 * All rule violations are collected, so a caller sees every problem at once.
 */
export function parseBeatTheClockSpec(
  input: unknown,
  template?: BeatTheClockSpecTemplate,
): BeatTheClockSpec {
  const parsed = beatTheClockSpecSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) =>
      i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message,
    );
    throw new BeatTheClockSpecError(issues);
  }

  const spec = parsed.data as BeatTheClockSpec;
  const issues = designIssuesFor(spec);
  if (template) issues.push(...templateIssues(spec, template));

  if (issues.length > 0) throw new BeatTheClockSpecError(issues);
  return spec;
}

// ---------------------------------------------------------------------------
// The inaugural first-experiment config (issue #116)
// ---------------------------------------------------------------------------

/**
 * `BEAT_THE_CLOCK_EXPERIMENT_1` — the concrete, founder-vetted config for the
 * INAUGURAL Beat the Clock A/B (issue ram-de/senu#116; pairs with Sidira #478 and
 * ram-de/sidira-simulator#484). A checked-in, schema-valid `BeatTheClockSpec` the
 * console can load as the first launch's seed; the pre-registration lives at
 * `docs/prereg/BEAT_THE_CLOCK_EXPERIMENT_1.md`.
 *
 * THE LEVER: the E2 EASY lever — `savingsFraming` (a "Save ₹X" pill + enlarged ₹
 * value on EVERY card), and NOTHING else. It is deliberately the cleanest of the
 * five locked levers (§8 of the design ANALYSIS) for a directional `converted`
 * prediction: E2's stated effect is "↑ OVERALL claim rate" — a SESSION-LEVEL push
 * that maps directly onto the binary primary outcome `converted` (did the
 * participant clear the floor by genuinely engaging?). E1 (urgency badge) by
 * contrast only pins ONE deal to the top, so its natural effect is on WHICH deal is
 * claimed, not on the session-level conversion — a muddier directional read. The
 * three HARD levers (sort, timer, decoy) are intentionally NOT used here: their
 * direction is ambiguous (the high-signal tests for later), whereas the inaugural
 * run wants a clean, easy-to-predict sanity-check effect.
 *
 * THE ARMS (role-named, §11): `control` carries the neutral baseline lever (value
 * sort, calm timer, NO savings pill); `treatment` carries the SAME lever PLUS
 * `savingsFraming: true` — a SINGLE presentation change, arm-INVARIANT payout
 * preserved (the arm carries no payout knob; realized ₹ is `clamp(sum claimed,
 * payoutBounds)` server-side, independent of arm). 50/50 over block size 2.
 *
 * POWER: MDE 0.07 (a realistic large effect — at the 120s default (#130) the retuned
 * pool tunes a sincere player to ₹45–60 vs a near-floor lazy player, so a
 * savings-framing nudge plausibly moves the floor-clearing rate ~7pp), alpha 0.05,
 * planned N 1700. The
 * two-proportion 80%-power conservative sizing requires N≥1602 at this MDE, so the
 * planned 1700 clears the gate with margin (verified by the pre-flight test). The
 * Sidira-side PREDICTED DIRECTION the calibration scores: `treatment` > `control`
 * on `converted` (savings framing lifts conversion), predicted lift ≈ +7pp.
 */
export const BEAT_THE_CLOCK_EXPERIMENT_1: BeatTheClockSpec = {
  templateId: "beat_the_clock.v1",
  arms: [
    // control — the neutral baseline: value sort, calm timer, no savings pill.
    {
      name: "control",
      role: "baseline",
      lever: { ...BTC_NEUTRAL_LEVER },
    },
    // treatment — the SINGLE lever change: the E2 "Save ₹X" savings framing.
    {
      name: "treatment",
      role: "manipulation",
      lever: { ...BTC_NEUTRAL_LEVER, savingsFraming: true },
    },
  ],
  personaSchema: "beat_the_clock.persona.v1",
  behaviorSchema: "beat_the_clock.v1",
  sessionDurationS: BTC_DEFAULT_SESSION_DURATION_S,
  // FROZEN at the original V1 ₹20–₹60 window (codex P2). Experiment 1 is a superseded,
  // not-for-live-use historical record; it must stay reproducible and must NOT inherit
  // the V2 uplift's ₹80 cap. Pinned to literals so a change to BTC_DEFAULT_MAX_PAISE
  // (the V2 default) never silently rewrites this preregistered config.
  payoutBounds: { minPaise: 2000, maxPaise: 6000 },
  randomization: { blockSize: 2, allocation: [0.5, 0.5] },
  // MDE 0.07 ⇒ requiredN 1602; planned 1700 clears the power gate with margin.
  power: { mde: 0.07, n: 1700, alpha: 0.05 },
  primaryOutcome: "converted",
};

/**
 * `BEAT_THE_CLOCK_EXPERIMENT_2` — the SUPERSEDING config (epic ram-de/senu#116;
 * pairs with Sidira #478 and ram-de/sidira-simulator#484). It fixes the two
 * scientific-validity flaws an external review found in Experiment 1 BEFORE any data
 * run; the sealed pre-registration is `docs/prereg/BEAT_THE_CLOCK_EXPERIMENT_2.md`,
 * which SUPERSEDES `BEAT_THE_CLOCK_EXPERIMENT_1.md`.
 *
 * FLAW 1 (ceilinged outcome) → FIX: the primary outcome is the CONTINUOUS
 * `earnedPaise` (the realized clamped ₹, server-derived from the arm-invariant
 * payout), scored on the SIGNED MEAN DIFFERENCE (treatment − control). The old binary
 * `converted = claims.length > 0` ceilinged at ≈100% (no variance). A binary
 * companion `earnedAboveBar` (`payoutPaise >= BTC_EARNED_ABOVE_BAR_PAISE`, ₹43) is the
 * directional sign-proportion read; the non-ceiling sim (`beatTheClockSim.test.ts`)
 * shows it splits ≈49% (NOT ~100%) with σ ≈ ₹18.64 spread.
 *
 * FLAW 2 (the obvious sanity-check lever) → FIX: the manipulation is the H2 LOUD
 * TIMER — a counter-intuitive lever whose direction humans can't reliably call —
 * NOT the self-evident E2 savings framing. `control` is the neutral baseline
 * (`timerStyle:"calm"`, value sort, nothing else); `treatment` is the SINGLE change
 * `timerStyle:"loud"`. The arm carries NO payout knob (the firewall is preserved).
 *
 * POWER: the primary is now a CONTINUOUS two-sample MEAN test, sized by
 * `requiredBeatTheClockMeanSampleSize` with the sim σ (`BTC_EARNED_PAISE_SD_PAISE`,
 * 1248 paise) and a registered mean-difference MDE of 300 paise (₹3): requiredN =
 * 544. Planned N = 1116 clears the gate with wide margin. Fixed-N, no peeking.
 *
 * The leakage firewall, server-side arm assignment, and the arm-invariant payout
 * function are UNCHANGED — only the outcome definition + the lever differ from Exp 1.
 */
export const BEAT_THE_CLOCK_EXPERIMENT_2: BeatTheClockSpec = {
  templateId: "beat_the_clock.v1",
  arms: [
    // control — the neutral baseline: value sort, CALM timer, nothing else.
    {
      name: "control",
      role: "baseline",
      lever: { ...BTC_NEUTRAL_LEVER },
    },
    // treatment — the SINGLE lever change: the H2 LOUD timer (counter-intuitive).
    {
      name: "treatment",
      role: "manipulation",
      lever: { ...BTC_NEUTRAL_LEVER, timerStyle: "loud" },
    },
  ],
  personaSchema: "beat_the_clock.persona.v1",
  behaviorSchema: "beat_the_clock.v1",
  sessionDurationS: BTC_DEFAULT_SESSION_DURATION_S,
  payoutBounds: { minPaise: BTC_DEFAULT_MIN_PAISE, maxPaise: BTC_DEFAULT_MAX_PAISE },
  randomization: { blockSize: 2, allocation: [0.5, 0.5] },
  // CONTINUOUS primary: `mde` is a MEAN DIFFERENCE in PAISE (450 = ₹4.50), NOT a
  // proportion. After the V2 payout uplift the realized-₹ σ rose 1248→1864 paise (the
  // mean rose ≈₹33→₹43, ~1.4×), so a PROPORTIONAL loud effect lands a larger absolute
  // paise shift — the MDE scales with it (₹3→₹4.50). With σ = 1864 ⇒ requiredN 540;
  // planned 1116 clears it comfortably.
  power: { mde: 450, n: 1116, alpha: 0.05 },
  primaryOutcome: "earnedPaise",
};

/** Non-throwing variant: `{ ok: true, spec }` or `{ ok: false, issues }`. Mirrors
 * the result-type discipline elsewhere in the package. */
export function safeParseBeatTheClockSpec(
  input: unknown,
  template?: BeatTheClockSpecTemplate,
):
  | { ok: true; spec: BeatTheClockSpec }
  | { ok: false; issues: string[] } {
  try {
    return { ok: true, spec: parseBeatTheClockSpec(input, template) };
  } catch (err) {
    if (err instanceof BeatTheClockSpecError) {
      return { ok: false, issues: err.issues };
    }
    throw err;
  }
}
