/**
 * Response-time BORDERLINE detection for the effort-bonus gate (issue #45, epic
 * #48). research/respondent-quality-scoring.md §2 (`attentive_deliberateness`).
 *
 * This module is PURE DOMAIN LOGIC ONLY — no IO, no clock. It answers one
 * question for `verifyCompletion`'s SUCCESS path (after every HARD gate has
 * passed): is this completion suspiciously FAST relative to the study's own
 * distribution of legitimate response times, such that its EFFORT-BONUS should
 * be WITHHELD for operator review while the base still auto-pays?
 *
 * Why response time, why this distribution:
 *  - The `completions` rows for a study ARE its distribution of legitimate
 *    response times: a rejected attempt (too_fast / attention_fail / dup / …)
 *    never creates a completion row, so the per-study mean/stddev computed over
 *    `completions` is a clean baseline of effortful answers.
 *  - A completion that cleared the hard `minTimeS` floor but is still an extreme
 *    low outlier vs that baseline is the low-effort / speed-running signal the
 *    bonus-withhold targets (§2 "attentive deliberateness … durationS vs
 *    per-study distribution").
 *
 * IMPORTANT — this is a SOFT, ONE-SIDED, bonus-only signal:
 *  - It NEVER rejects a completion and NEVER changes a payment amount. It only
 *    sets `borderline=true`, which WITHHOLDS the effort-bonus for operator
 *    review; the base pay is unaffected.
 *  - It is ONE-SIDED: only suspiciously FAST (`z < −zThreshold`) is borderline.
 *    An unusually SLOW completion is NOT fraud-suspicious, so it does NOT
 *    withhold the bonus here. (A slow answer lowers the `attentive_deliberateness`
 *    QUALITY signal — that is #46's concern, a separate system; we emit NO
 *    quality observations here.)
 */

export interface ResponseTimeStats {
  /** Number of completions in the study's distribution (the sample size). */
  count: number;
  /** Mean of `duration_s` over the study's completions. */
  mean: number;
  /** Sample standard deviation (`stddev_samp`) of `duration_s`. */
  stddev: number;
}

/**
 * Minimum number of prior completions a study must have before any completion is
 * eligible to be flagged `borderline` by response time. Default 30.
 *
 * Justification: the z-score is only meaningful once the study has a STABLE
 * distribution. With a handful of completions the mean/stddev are noisy, so an
 * early honest respondent could be flagged purely because the warm-up sample
 * happened to be slow. 30 is the conventional small-sample stability threshold
 * (the point at which a sample mean/sd are treated as reasonable estimates),
 * and it is deliberately conservative: a false withhold costs a REAL PERSON
 * their bonus until an operator reviews, so we would rather flag nothing until
 * the baseline is trustworthy.
 */
export const RESPONSE_TIME_WARMUP_MIN = 30;

/**
 * The z-score magnitude below which (i.e. `z < −zThreshold`) a completion is
 * suspiciously fast. Default 3.0.
 *
 * Justification: ~3σ is a conservative outlier boundary — under a roughly normal
 * baseline only ~0.13% of legitimate completions fall below −3σ, so the
 * false-withhold rate on honest respondents is tiny. Because a withhold delays a
 * real person's earned bonus pending human review, we err toward NOT flagging:
 * a higher threshold means fewer honest people held, at the cost of letting some
 * moderately-fast low-effort completions through (those are caught downstream by
 * the #46 quality signal and operator re-flag, not by withholding pay here).
 */
export const RESPONSE_TIME_Z_THRESHOLD = 3.0;

/**
 * The standard z-score of `durationS` against the study's response-time
 * distribution: `(durationS − mean) / stddev`. Negative ⇒ faster than the mean,
 * positive ⇒ slower. The caller MUST guard `stddev > 0` before relying on this
 * (division by zero otherwise); `isBorderlineByResponseTime` does so.
 */
export function responseTimeZScore(
  durationS: number,
  stats: Pick<ResponseTimeStats, "mean" | "stddev">,
): number {
  return (durationS - stats.mean) / stats.stddev;
}

export interface BorderlineByResponseTimeInput {
  /** This completion's response time in seconds (`body.duration_s`). */
  durationS: number;
  /** The study's response-time distribution over prior completions. */
  stats: ResponseTimeStats;
  /** Minimum prior-completion count before flagging (default warmup const). */
  warmupMin: number;
  /** z magnitude below which the completion is suspiciously fast (default const). */
  zThreshold: number;
}

/**
 * Returns `true` ONLY when ALL of:
 *  1. the study has reached warm-up (`stats.count >= warmupMin`) — no flagging
 *     until the distribution is stable;
 *  2. `stats.stddev > 0` — a degenerate (zero-variance) baseline has no outliers,
 *     so we never flag (guards division-by-zero too); and
 *  3. the completion is suspiciously FAST: `z < −zThreshold`.
 *
 * SLOW completions (`z >= 0`, or any `z > −zThreshold`) are NEVER borderline —
 * slowness is not fraud-suspicious for the bonus-withhold (see module doc / #46).
 * This function is PURE: no IO, no quality observations emitted.
 */
export function isBorderlineByResponseTime(
  input: BorderlineByResponseTimeInput,
): boolean {
  const { durationS, stats, warmupMin, zThreshold } = input;

  // (1) Warm-up: too few completions ⇒ distribution not yet stable ⇒ never flag.
  if (stats.count < warmupMin) return false;

  // (2) Degenerate distribution ⇒ no outliers + guard division-by-zero.
  if (!(stats.stddev > 0)) return false;

  // (3) Suspiciously fast: strictly below −zThreshold. Slow is never borderline.
  const z = responseTimeZScore(durationS, stats);
  return z < -zThreshold;
}
