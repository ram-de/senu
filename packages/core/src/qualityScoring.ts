/**
 * Respondent QUALITY SCORING — the Beta-Binomial math as PURE functions
 * (issue #44, epic #48). research/respondent-quality-scoring.md §3 (the math +
 * the rules) and §2 (the dimensions + trait-vs-state classification).
 *
 * This module is PURE DOMAIN LOGIC ONLY: the scoring math as pure functions
 * (no IO, no Date.now() — `now` is always injected), a per-dimension config
 * table, and the §3 reliability/clamp rules. It is NOT wired into the live flow:
 *  - it does NOT touch `completionService`, onboarding, or `startTask` (that is
 *    #46);
 *  - it does NOT touch `verifyCompletion` (still the sole payment authority);
 *  - NOTHING in the live path calls these functions yet.
 *
 * The shape mirrors `admission.ts`: pure exported functions + exported config +
 * exported types, consumed through `@senu/core` (`index.ts`). The persistence
 * seam (`QualityStore`, `QualityProfile`, …) is the merged #43 `quality.ts`;
 * this module produces the posterior STATE those rows store, never persists it.
 *
 * §3 model (verbatim):
 *
 *   cell_mean  = (n_cell·hist_cell_mean + k_global·global_mean) / (n_cell + k_global)
 *   prior_mean = (k_cell·cell_mean + k_onboard·onboard_score) / (k_cell + k_onboard)
 *
 *   a0 = 1 + k_seed·prior_mean      # k_seed small (2–4): onboarding can NEVER label
 *   b0 = 1 + k_seed·(1 − prior_mean)
 *
 *   per completion (signal o_d in [0,1], reliability weight w):
 *     decay = exp(−days_since_last_update / half_life_d)   # trait dims: no decay
 *     a' = 1 + decay·(a−1) + w·o_d
 *     b' = 1 + decay·(b−1) + w·(1−o_d)
 *     mean       = a' / (a'+b')
 *     confidence = 1 − exp(−(a'+b'−2)/n_conf_d)
 */

import type { FraudKind } from "./repos.js";
import type { QualityDimension, QualityObservation } from "./quality.js";

import { RESPONSE_TIME_Z_THRESHOLD } from "./responseTime.js";

// ===========================================================================
// Per-dimension config (§2 dimensions + §3 trait-vs-state)
// ===========================================================================

/**
 * Whether a dimension is a stable TRAIT (never decays — language, local-context,
 * identity; §3 "stable traits … don't decay") or a behavioral STATE (decays with
 * a half-life toward the cell prior, lowering confidence; §3 "behavioral state …
 * decays … reverting toward the cell prior with lowering confidence").
 */
export type QualityDimensionKind = "trait" | "state";

/** Per-dimension scoring config (§2/§3). One entry per `QualityDimension`. */
export interface QualityDimensionConfig {
  kind: QualityDimensionKind;
  /**
   * State half-life in days (§3: H ≈ 21–60). `null` for traits, which never
   * decay (`decays:false` ⇒ decay = 1 regardless of elapsed time).
   */
  halfLifeDays: number | null;
  /**
   * `n_conf_d` — the confidence scale: confidence = 1 − exp(−nEff/nConf). Larger
   * ⇒ confidence accrues more slowly (more evidence demanded). Fraud-sensitive /
   * harder-to-observe dims use a larger nConf; cheap behavioral dims a smaller one.
   */
  nConf: number;
  /**
   * Default `k_seed` for the onboarding prior (§3: small, 2–4, so onboarding can
   * NEVER permanently label — the seeded nEff = kSeed is tiny vs real completions).
   */
  kSeed: number;
}

/**
 * The §2 + §3 per-dimension table. Trait vs state is grounded in §2's "Behavioral
 * refiner" column and §3's explicit list (language, local-context, numeracy =
 * traits; attentiveness, reliability, responsiveness = state):
 *
 *  - identity_confidence — TRAIT. "one unique payable human" — a near-immutable
 *    property of the account/device/phone, not a thing that drifts week to week.
 *    Large nConf (8): identity is fraud-sensitive, demand more evidence before
 *    confidence is high.
 *  - protocol_adherence — STATE (H=30). "follows instructions" is behavioral and
 *    can lapse/improve; §3 lists attentiveness/reliability/responsiveness as the
 *    decaying behavioral cluster and protocol adherence sits with them.
 *  - attentive_deliberateness — STATE (H=21). The most volatile behavioral signal
 *    (effort on THIS task); shortest half-life so a recent lapse dominates.
 *  - language_comfort_ta / language_comfort_en — TRAIT. §3 names "language" as the
 *    canonical non-decaying trait — practical fluency does not fade in weeks.
 *  - expressive_richness — TRAIT. Free-text expressive ability is a stable skill
 *    (§2 "useful free-text"); §3 groups it with the durable language traits. Larger
 *    nConf (6): richer signal but noisier per-observation, so accrue confidence slower.
 *  - local_context_salience — TRAIT. §3 names "local-context" alongside language as
 *    a non-decaying trait — lived TN familiarity is stable.
 *  - reliability — STATE (H=45). §3's "reliability/responsiveness" decaying cluster:
 *    a ghosting respondent must re-enter exploration rather than carry a stale 0.9.
 *    Longer half-life than attention — show-up reputation is slower-moving than a
 *    single task's effort.
 *  - device_session_stability — STATE (H=60). Behavioral (can a heavy task complete
 *    on this device/network) but the slowest-moving state — hardware/network change
 *    rarely; longest half-life of the state dims.
 *  - experimental_neutrality — TRAIT. §2 seeds it neutral and it reflects clean-arm
 *    balance, a structural property; treat as a non-decaying trait (large nConf 8,
 *    it is rarely observed directly).
 *
 * kSeed: behavioral/state dims use 3 (the §3 midpoint of 2–4), traits 2 (the most
 * gameable onboarding proxies — language/richness/local-context come straight from
 * the calibration quiz, so seed the WEAKEST prior so real completions dominate fast).
 * identity/experimental_neutrality use 3 — their onboarding proxy (OTP/uniqueness,
 * seeded-neutral) is harder to game than the open-text quiz.
 */
export const QUALITY_DIMENSION_CONFIG: Readonly<
  Record<QualityDimension, QualityDimensionConfig>
> = {
  identity_confidence: { kind: "trait", halfLifeDays: null, nConf: 8, kSeed: 3 },
  protocol_adherence: { kind: "state", halfLifeDays: 30, nConf: 4, kSeed: 3 },
  attentive_deliberateness: {
    kind: "state",
    halfLifeDays: 21,
    nConf: 4,
    kSeed: 3,
  },
  language_comfort_ta: { kind: "trait", halfLifeDays: null, nConf: 5, kSeed: 2 },
  language_comfort_en: { kind: "trait", halfLifeDays: null, nConf: 5, kSeed: 2 },
  expressive_richness: { kind: "trait", halfLifeDays: null, nConf: 6, kSeed: 2 },
  local_context_salience: {
    kind: "trait",
    halfLifeDays: null,
    nConf: 5,
    kSeed: 2,
  },
  reliability: { kind: "state", halfLifeDays: 45, nConf: 5, kSeed: 3 },
  device_session_stability: {
    kind: "state",
    halfLifeDays: 60,
    nConf: 5,
    kSeed: 3,
  },
  experimental_neutrality: {
    kind: "trait",
    halfLifeDays: null,
    nConf: 8,
    kSeed: 3,
  },
} as const;

/** Look up a dimension's config (total over the `QualityDimension` union). */
export function dimensionConfig(
  dimension: QualityDimension,
): QualityDimensionConfig {
  return QUALITY_DIMENSION_CONFIG[dimension];
}

/** True iff the dimension decays (state); traits never decay (§3). */
export function dimensionDecays(dimension: QualityDimension): boolean {
  return QUALITY_DIMENSION_CONFIG[dimension].kind === "state";
}

// ===========================================================================
// Small pure Beta helpers
// ===========================================================================

const MS_PER_DAY = 86_400_000;

/** Posterior mean of a Beta(alpha, beta): alpha / (alpha + beta). */
export function mean(alpha: number, beta: number): number {
  return alpha / (alpha + beta);
}

/**
 * Effective sample size = alpha + beta − 2. The Beta(1,1) uniform prior carries
 * nEff = 0 (no evidence); each unit-weight observation adds 1. Confidence and the
 * onboarding clamp are both expressed in this currency.
 */
export function effectiveSampleSize(alpha: number, beta: number): number {
  return alpha + beta - 2;
}

/**
 * Confidence = 1 − exp(−nEff / nConf) (§3). Grows monotonically from 0 (fresh,
 * nEff=0) toward — but never reaching — 1 as evidence accrues; surfaced SEPARATELY
 * from the point estimate so a new respondent is UNCERTAIN, never BAD.
 */
export function confidence(alpha: number, beta: number, nConf: number): number {
  const nEff = effectiveSampleSize(alpha, beta);
  return 1 - Math.exp(-nEff / nConf);
}

/** Whole days elapsed (fractional) from `lastObservedAt` to `now`; 0 if no prior. */
function daysSince(lastObservedAt: Date | null, now: Date): number {
  if (lastObservedAt === null) return 0;
  const ms = now.getTime() - lastObservedAt.getTime();
  return ms <= 0 ? 0 : ms / MS_PER_DAY;
}

// ===========================================================================
// Prior seeding (onboarding → weak prior, §3)
// ===========================================================================

export interface CellMeanInput {
  /** n_cell — number of historical respondents in this demographic cell. */
  nCell: number;
  /** hist_cell_mean — the cell's historical mean on this dimension. */
  histCellMean: number;
  /** k_global — global-shrinkage strength (pseudo-count toward the global mean). */
  kGlobal: number;
  /** global_mean — the all-cells mean on this dimension. */
  globalMean: number;
}

/**
 * cell_mean = (n_cell·hist_cell_mean + k_global·global_mean) / (n_cell + k_global)
 * — the demographic cell's mean SHRUNK toward the global mean (§3). A sparse cell
 * (small n_cell) leans on the global mean; a dense cell trusts its own history.
 */
export function cellMean(input: CellMeanInput): number {
  const { nCell, histCellMean, kGlobal, globalMean } = input;
  return (nCell * histCellMean + kGlobal * globalMean) / (nCell + kGlobal);
}

export interface PriorMeanInput {
  /** k_cell — weight on the demographic-cell prior. */
  kCell: number;
  /** cell_mean — the shrunk cell mean (from `cellMean`). */
  cellMean: number;
  /** k_onboard — weight on the onboarding calibration score. */
  kOnboard: number;
  /** onboard_score — the onboarding/calibration proxy in [0,1]. */
  onboardScore: number;
}

/**
 * prior_mean = (k_cell·cell_mean + k_onboard·onboard_score) / (k_cell + k_onboard)
 * — blend the demographic-cell prior with the onboarding calibration score (§3).
 */
export function priorMean(input: PriorMeanInput): number {
  const { kCell, cellMean, kOnboard, onboardScore } = input;
  return (kCell * cellMean + kOnboard * onboardScore) / (kCell + kOnboard);
}

export interface SeedPriorInput {
  /** prior_mean — the blended prior mean (from `priorMean`). */
  priorMean: number;
  /** k_seed — small pseudo-count (2–4); the seeded prior's nEff = k_seed. */
  kSeed: number;
}

export interface BetaParams {
  alpha: number;
  beta: number;
}

/**
 * seedPrior → { alpha = 1 + k_seed·prior_mean, beta = 1 + k_seed·(1−prior_mean) }
 * (§3). The "+1" base is the uniform Beta(1,1); k_seed is small so the seeded
 * posterior carries nEff = k_seed — onboarding can NEVER permanently label, and a
 * handful of real completions dominate it.
 */
export function seedPrior(input: SeedPriorInput): BetaParams {
  const { priorMean, kSeed } = input;
  return {
    alpha: 1 + kSeed * priorMean,
    beta: 1 + kSeed * (1 - priorMean),
  };
}

// ===========================================================================
// Onboarding clamp (§3: nEff ≤ k_seed, mean ≤ ~0.85 until ≥3 behavioral obs)
// ===========================================================================

/** Default mean cap on a still-onboarding prior (§3 "mean ≤ ~0.85"). */
export const ONBOARDING_MEAN_CAP = 0.85;
/** Behavioral observations required to lift the onboarding clamp (§3 "≥3"). */
export const ONBOARDING_BEHAVIORAL_GATE = 3;

export interface ClampOnboardingPriorInput {
  /** The seeded prior to clamp (from `seedPrior`). */
  prior: BetaParams;
  /** k_seed used to seed it — the clamp bounds nEff ≤ k_seed. */
  kSeed: number;
  /**
   * How many BEHAVIORAL (real-completion) observations exist for this
   * (participant, dimension) so far. The clamp lifts at `>= behavioralGate`.
   */
  behavioralObservations: number;
  /** Mean cap while still onboarding (default `ONBOARDING_MEAN_CAP`). */
  meanCap?: number;
  /** Behavioral-obs gate (default `ONBOARDING_BEHAVIORAL_GATE`). */
  behavioralGate?: number;
}

/**
 * Clamp a seeded onboarding prior so the quiz can't be gamed into a high label
 * (§3 "Onboarding scores are clamped: nEff ≤ k_seed, cap mean ≤ ~0.85 until ≥3
 * behavioral observations"):
 *
 *  - nEff ≤ k_seed: if the prior's nEff (= alpha+beta−2) exceeds k_seed, shrink the
 *    total pseudo-count to k_seed+2 while PRESERVING the Beta mean exactly (we scale
 *    alpha/beta by the same factor). `seedPrior` already yields nEff = k_seed, so
 *    this only bites on a malformed/over-seeded input — it makes the invariant
 *    explicit and total.
 *  - Beta mean ≤ meanCap UNTIL there are ≥ behavioralGate behavioral observations:
 *    a quiz-only profile's actual Beta mean can never read above the cap (the mean
 *    is set EXACTLY to meanCap at the current nEff); once enough real completions
 *    exist the cap lifts (the posterior, not the prior, then carries the score).
 *
 * Both clamps act on the ACTUAL Beta mean/total (not the seedPrior `1+n·m` form),
 * so the bounds hold exactly. Once the gate is met the input is returned UNCHANGED.
 */
export function clampOnboardingPrior(
  input: ClampOnboardingPriorInput,
): BetaParams {
  const {
    prior,
    kSeed,
    behavioralObservations,
    meanCap = ONBOARDING_MEAN_CAP,
    behavioralGate = ONBOARDING_BEHAVIORAL_GATE,
  } = input;

  // Gate met → real behavior governs; leave the posterior untouched.
  if (behavioralObservations >= behavioralGate) return prior;

  // Work in (total, m) space so each clamp is exact and independent:
  //   total = alpha + beta (nEff = total − 2),  m = alpha / total (the Beta mean).
  // alpha = m·total, beta = (1−m)·total reconstructs the params. This keeps the
  // Beta MEAN fixed while shrinking nEff, and lets the mean cap hit exactly.
  const total = prior.alpha + prior.beta;
  let m = prior.alpha / total;

  // nEff ≤ k_seed: cap the total pseudo-count at kSeed + 2 (mean unchanged).
  const cappedTotal = Math.min(total, kSeed + 2);

  // Beta mean ≤ meanCap.
  if (m > meanCap) m = meanCap;

  return { alpha: m * cappedTotal, beta: (1 - m) * cappedTotal };
}

// ===========================================================================
// Fraud flags as reliability weights (§3, Huber-style — down-weight, never discard)
// ===========================================================================

/** Generic fraud-flag down-weight (§3 "any fraudFlags row → w → ~0.1"). */
export const FRAUD_DOWNWEIGHT = 0.1;
/** The Sybil-cluster fraud kinds — they SHARE one down-weighted contribution. */
export const SYBIL_FRAUD_KINDS: readonly FraudKind[] = [
  "device_dup",
  "phone_dup",
  "vpa_dup",
] as const;

export interface ReliabilityWeightResult {
  /** The reliability weight `w` to apply to this completion's signal. */
  weight: number;
  /**
   * A protocol_adherence signal OVERRIDE: when `attention_fail` is present, §3
   * mandates a DIRECT o_d = 0 on protocol_adherence (not merely a down-weight).
   * `{ dimension, signal }` when an override applies; null otherwise.
   */
  protocolOverride: { dimension: QualityDimension; signal: 0 } | null;
  /**
   * Which rule set the weight, for the audit log / explanation substrate. One of:
   * `clean`, `zero_too_fast`, `zero_velocity`, `downweight`.
   */
  reason: "clean" | "zero_too_fast" | "zero_velocity" | "downweight";
}

/**
 * Map a completion's fraud flags to a reliability weight (§3). PRECEDENCE, hardest
 * first (the rules are intentionally ordered so a stricter rule always wins):
 *
 *  1. `too_fast`  → w = 0 (no movement — `zero_too_fast`). Highest precedence:
 *     a too-fast completion carries no usable signal at all.
 *  2. `velocity`  → w = 0 (`zero_velocity`).
 *  3. ANY OTHER fraud flag (incl. a Sybil-cluster member) → w = 0.1
 *     (`downweight`, Huber-style — down-weight, NEVER discard).
 *  4. No fraud flags → w = 1 (`clean`).
 *
 * SYBIL CLUSTER: `device_dup` + `phone_dup` + `vpa_dup` are ONE shared signal of
 * duplication, so a completion flagged with several of them still yields a SINGLE
 * 0.1 down-weight — never 0.1³ or three separate contributions (§3 "Sybil clusters
 * share one down-weighted contribution, not one each"). Because the weight is a
 * single scalar applied to the one completion signal, returning 0.1 once IS the
 * single shared contribution; callers must apply it once per completion, not per flag.
 *
 * `attention_fail` is ORTHOGONAL to the weight: it additionally forces a direct
 * o_d = 0 on protocol_adherence (returned as `protocolOverride`). It does NOT by
 * itself zero or down-weight other dimensions' weights — absent a too_fast/velocity/
 * other flag, attention_fail alone leaves w = 1 for non-protocol dims while still
 * pinning protocol_adherence's signal to 0.
 */
export function reliabilityWeight(
  fraudKinds: readonly FraudKind[],
): ReliabilityWeightResult {
  const set = new Set(fraudKinds);

  const protocolOverride = set.has("attention_fail")
    ? ({ dimension: "protocol_adherence" as QualityDimension, signal: 0 } as const)
    : null;

  // Precedence 1 + 2: hard zeros win over everything.
  if (set.has("too_fast")) {
    return { weight: 0, protocolOverride, reason: "zero_too_fast" };
  }
  if (set.has("velocity")) {
    return { weight: 0, protocolOverride, reason: "zero_velocity" };
  }

  // Precedence 3: any remaining flag (Sybil members, attention_fail, …) →
  // ONE shared down-weight. `attention_fail` alone also lands here (it IS a flag).
  if (set.size > 0) {
    return { weight: FRAUD_DOWNWEIGHT, protocolOverride, reason: "downweight" };
  }

  // Precedence 4: clean.
  return { weight: 1, protocolOverride: null, reason: "clean" };
}

// ===========================================================================
// Per-completion update (§3 Beta-Binomial posterior update with decay)
// ===========================================================================

export interface UpdateProfileInput {
  /** Current posterior alpha (the prior/previous posterior). */
  alpha: number;
  /** Current posterior beta. */
  beta: number;
  /** When this (participant, dimension) was last updated; null for a fresh prior. */
  lastObservedAt: Date | null;
  /** "Now" — INJECTED (the module is pure; never reads the clock itself). */
  now: Date;
  /** State half-life in days (§3 H ≈ 21–60). Ignored when `decays` is false. */
  halfLifeDays: number | null;
  /** The observed signal o_d in [0,1]. */
  signal: number;
  /** The reliability weight w (from `reliabilityWeight`); 0 ⇒ no movement. */
  weight: number;
  /** Whether this dimension decays (state) or not (trait). Trait ⇒ decay = 1. */
  decays: boolean;
  /** `n_conf_d` for the returned confidence (per-dimension config). */
  nConf: number;
}

export interface UpdateProfileResult extends BetaParams {
  mean: number;
  confidence: number;
  /** The decay factor applied (1 for traits / zero elapsed; <1 for stale state). */
  decay: number;
}

/**
 * The §3 per-completion posterior update with trait-vs-state decay:
 *
 *   decay = decays ? exp(−daysSince(lastObservedAt, now) / halfLifeDays) : 1
 *   alpha' = 1 + decay·(alpha − 1) + weight·signal
 *   beta'  = 1 + decay·(beta  − 1) + weight·(1 − signal)
 *
 * Decay shrinks the accumulated evidence (alpha−1, beta−1) toward the Beta(1,1)
 * prior BEFORE adding the new observation, so a stale STATE dimension reverts
 * toward the prior with LOWER confidence (a ghosting respondent re-enters
 * exploration instead of carrying a stale high mean). TRAIT dims pass `decays:false`
 * ⇒ decay = 1, so they never forget. A weight of 0 (too_fast/velocity) adds nothing
 * to alpha/beta — but a stale STATE dim still decays (time passed regardless), which
 * is the intended "revert toward prior" behavior even on a discarded completion.
 *
 * Pure: `now` is injected; no IO. With `halfLifeDays` null on a state dim the
 * decay is treated as 1 (no half-life ⇒ nothing to decay against).
 */
export function updateProfile(input: UpdateProfileInput): UpdateProfileResult {
  const {
    alpha,
    beta,
    lastObservedAt,
    now,
    halfLifeDays,
    signal,
    weight,
    decays,
    nConf,
  } = input;

  const decay =
    decays && halfLifeDays !== null && halfLifeDays > 0
      ? Math.exp(-daysSince(lastObservedAt, now) / halfLifeDays)
      : 1;

  const nextAlpha = 1 + decay * (alpha - 1) + weight * signal;
  const nextBeta = 1 + decay * (beta - 1) + weight * (1 - signal);

  return {
    alpha: nextAlpha,
    beta: nextBeta,
    mean: mean(nextAlpha, nextBeta),
    confidence: confidence(nextAlpha, nextBeta, nConf),
    decay,
  };
}

// ===========================================================================
// trait_mean / recent_mean (§3 "store both … where relevant")
// ===========================================================================

/**
 * The trait mean — the §3 NON-DECAYING view of the posterior: simply the Beta
 * mean of (alpha, beta) WITHOUT applying any time decay. This is the durable
 * "what we believe in the long run" estimate stored as `trait_mean`.
 */
export function traitMean(alpha: number, beta: number): number {
  return mean(alpha, beta);
}

export interface RecentMeanInput {
  alpha: number;
  beta: number;
  lastObservedAt: Date | null;
  now: Date;
  halfLifeDays: number | null;
}

/**
 * The recent mean — the §3 DECAYED view: the Beta mean AFTER decaying the
 * accumulated evidence toward the prior by the elapsed-time factor (no new
 * observation added). For a state dim this drifts back toward 0.5 (the Beta(1,1)
 * mean) as a respondent goes quiet, surfacing the "stale 0.9 → re-explore" signal;
 * for a trait dim (`halfLifeDays` null) it equals `traitMean`. Stored as `recent_mean`.
 */
export function recentMean(input: RecentMeanInput): number {
  const { alpha, beta, lastObservedAt, now, halfLifeDays } = input;
  const decay =
    halfLifeDays !== null && halfLifeDays > 0
      ? Math.exp(-daysSince(lastObservedAt, now) / halfLifeDays)
      : 1;
  const a = 1 + decay * (alpha - 1);
  const b = 1 + decay * (beta - 1);
  return mean(a, b);
}

// ===========================================================================
// attentive_deliberateness signal from a response-time z-score (#45 → #46)
// ===========================================================================

/**
 * Map a response-time z-score to the `attentive_deliberateness` observation signal
 * o_d in [0,1] (#46, §2/§45). GRADED and ONE-SIDED (fast-penalty only), consistent
 * with #45's fast-only borderline gate:
 *
 *   o_d = clamp((z + RESPONSE_TIME_Z_THRESHOLD) / RESPONSE_TIME_Z_THRESHOLD, 0, 1)
 *
 * Boundaries (zThreshold = 3):
 *   - z ≤ −3  ⇒ 0   — implausibly fast (≥3σ below the study mean): zero effort signal.
 *   - z = −1.5 ⇒ 0.5 — halfway into the fast tail.
 *   - z = 0   ⇒ 1   — exactly the study mean: full credit.
 *   - z ≥ 0   ⇒ 1   — typical OR SLOWER is fine; slowness is NOT penalized here
 *                     (it lowers no quality signal — matching §2/§45's one-sided rule).
 *
 * SLOWNESS IS NOT PENALIZED: the upper clamp pins everything from z=0 up to 1, so a
 * slow respondent is never marked low on attentiveness by this signal (a slow answer
 * is not fraud-suspicious; §45). Pure: no IO, no clock.
 */
export function attentiveDeliberatenessSignal(
  z: number,
  zThreshold: number = RESPONSE_TIME_Z_THRESHOLD,
): number {
  const raw = (z + zThreshold) / zThreshold;
  if (raw < 0) return 0;
  if (raw > 1) return 1;
  return raw;
}

// ===========================================================================
// Pure profile recompute from the append-only observation log (#46, §5)
// ===========================================================================

export interface RecomputeProfileResult extends BetaParams {
  mean: number;
  confidence: number;
  /** The §3 non-decaying trait view of the final posterior. */
  traitMean: number;
  /** The §3 decayed recent view of the final posterior at the last observation. */
  recentMean: number;
  /** The `observed_at` of the LAST folded observation; null for an empty log. */
  lastObservedAt: Date | null;
}

/**
 * Recompute a (participant, dimension) profile by folding `updateProfile` (#44)
 * over the dimension's FULL append-only observation log, ORDERED by `observedAt`,
 * starting from the NEUTRAL unobserved prior Beta(1,1) (alpha=1, beta=1 — the #43
 * schema default; full cell-mean prior seeding is onboarding/v1, out of scope here).
 *
 * For each step the decay input is the per-step gap: `daysSince` = the elapsed time
 * from the PREVIOUS observation's `observedAt` to THIS one's (so a state dim decays
 * between observations exactly as it would have online); 0 for the first observation.
 * `updateProfile` derives that decay internally from `(lastObservedAt, now)`, so we
 * pass the previous observation's time as `lastObservedAt` and this observation's
 * time as `now`.
 *
 * THE SOURCE OF TRUTH (#46/§5 "every score reconstructible"): because this is a pure
 * fold over the WHOLE append-only log from a fixed prior, recomputing always yields
 * the SAME posterior regardless of how many times the emission replayed — the profile
 * is idempotent + self-healing. Combined with the idempotent append (one row per
 * (completion, dimension)), a duplicated/replayed completion produces an identical log
 * and therefore an identical profile: no double-counting.
 *
 * An EMPTY log returns the neutral prior (mean 0.5, confidence 0, lastObservedAt null).
 * Pure: no IO, no clock — every time comes from the observations themselves.
 */
export function recomputeProfileFromObservations(
  observations: readonly QualityObservation[],
  dimension: QualityDimension,
): RecomputeProfileResult {
  const cfg = QUALITY_DIMENSION_CONFIG[dimension];
  const decays = cfg.kind === "state";

  // Defensive: fold in observedAt order (callers pass listObservations output,
  // which is already ordered, but the fold's correctness depends on it).
  const ordered = [...observations].sort(
    (a, b) => a.observedAt.getTime() - b.observedAt.getTime(),
  );

  // Start from the neutral unobserved Beta(1,1) prior.
  let alpha = 1;
  let beta = 1;
  let prevObservedAt: Date | null = null;

  for (const obs of ordered) {
    const res = updateProfile({
      alpha,
      beta,
      // `lastObservedAt` = the PREVIOUS observation's time (null for the first);
      // `now` = THIS observation's time. updateProfile decays over their gap.
      lastObservedAt: prevObservedAt,
      now: obs.observedAt,
      halfLifeDays: cfg.halfLifeDays,
      signal: obs.value,
      weight: obs.weight,
      decays,
      nConf: cfg.nConf,
    });
    alpha = res.alpha;
    beta = res.beta;
    prevObservedAt = obs.observedAt;
  }

  const finalMean = mean(alpha, beta);
  const finalConfidence = confidence(alpha, beta, cfg.nConf);

  return {
    alpha,
    beta,
    mean: finalMean,
    confidence: finalConfidence,
    // trait view = the undecayed Beta mean; recent view = decayed to the last obs.
    traitMean: traitMean(alpha, beta),
    recentMean: recentMean({
      alpha,
      beta,
      lastObservedAt: prevObservedAt,
      now: prevObservedAt ?? new Date(0),
      halfLifeDays: cfg.halfLifeDays,
    }),
    lastObservedAt: prevObservedAt,
  };
}
