/**
 * Respondent QUALITY OBSERVATION emission — the LIVE completion-flow wiring
 * (issue #46, epic #48). research/respondent-quality-scoring.md §5 (Integration &
 * data model) + §8 v0 ("derive protocol_adherence, attentive_deliberateness,
 * reliability from data already collected").
 *
 * PURE ORCHESTRATION: all IO via injected deps (a `QualityStore` + the study
 * response-time aggregate `getStudyResponseTimeStats` + an injected `now`). No
 * clock, no DB, no network read directly. This module is BEST-EFFORT and runs
 * AFTER the money transaction (`applyCompletion`) has committed — it NEVER touches
 * `verifyCompletion` (still the sole payment authority), NEVER changes a payment,
 * and the caller wraps it in try/catch so a quality error can never roll back or
 * block a payout. The participant is paid regardless of the scoring outcome.
 *
 * ATOMIC + SERIALIZED + ALWAYS-REFOLD (#46 correctness): the append-only
 * observation log is the SOURCE OF TRUTH; the profile is a derived CACHE. Each
 * dimension's emit runs inside ONE `quality.transaction(...)` that (a) takes a
 * per-(participant, dimension) `lockProfile` serialization lock, (b) appends the
 * observation idempotently via `appendObservationIfNew` (the partial unique on
 * `(completion_id, dimension)` makes a replay a no-op), then (c) ALWAYS refolds the
 * WHOLE log via the pure `recomputeProfileFromObservations` and upserts the cache —
 * even on a replay/no-op append. Three guarantees follow:
 *   - ATOMICITY: append + refold + upsert commit/roll-back together, so a mid-emit
 *     failure can never leave an orphan observation with a stale profile.
 *   - SELF-HEALING: because we ALWAYS refold (not only on a fresh row), a later
 *     replay re-derives the identical profile from the log and REPAIRS any drift a
 *     prior partial failure left behind (idempotent — same log ⇒ same posterior).
 *   - SERIALIZATION: `lockProfile` makes two concurrent emits for the same key run
 *     one-at-a-time, each seeing the prior's committed observation before it refolds,
 *     so neither clobbers the other (no last-writer-wins lost update).
 * The `appended` flag still means "a NEW row landed" (false on a replay no-op).
 */

import type {
  AppendQualityObservationInput,
  QualityDimension,
  QualityStore,
} from "./quality.js";
import {
  attentiveDeliberatenessSignal,
  recomputeProfileFromObservations,
} from "./qualityScoring.js";
import {
  RESPONSE_TIME_WARMUP_MIN,
  responseTimeZScore,
  type ResponseTimeStats,
} from "./responseTime.js";

/** The IO seam for quality emission — injected so the module stays pure/testable. */
export interface RecordCompletionQualityDeps {
  /** The read/write quality store (Drizzle-backed in prod, faked in tests). */
  quality: QualityStore;
  /**
   * The study's response-time distribution over its existing completions (the same
   * aggregate #45 uses). Post-commit the CURRENT completion is already inserted, so
   * its `durationS` is included in these stats — at warmup ≥ 30 the self-inclusion
   * shift on the mean/stddev is negligible (a single point among ≥30), so we accept
   * it rather than re-querying an exclusive distribution.
   */
  getStudyResponseTimeStats(studyId: string): Promise<ResponseTimeStats>;
  /** "Now" — INJECTED, consistent with the rest of the completion flow. */
  now(): Date;
}

/** The normalized fields a recorded completion contributes to quality emission. */
export interface RecordCompletionQualityInput {
  participantId: string;
  studyId: string;
  attemptId: string;
  /** The completion row id — the idempotency key half (with dimension). */
  completionId: string;
  /** This completion's response time in seconds (`completions.duration_s`). */
  durationS: number;
}

/** A single emitted dimension's outcome, for the audit/return summary. */
export interface EmittedDimension {
  dimension: QualityDimension;
  signalKind: string;
  value: number;
  /** false when the append was a replay no-op (the row already existed). */
  appended: boolean;
}

export interface RecordCompletionQualityResult {
  emitted: EmittedDimension[];
}

// ---------------------------------------------------------------------------
// v0 signal kinds (free-form text; the set grows in later tickets — §43 schema).
// ---------------------------------------------------------------------------

const SIGNAL_RESPONSE_TIME_Z = "response_time_z";
const SIGNAL_COMPLETION_PROTOCOL = "completion_protocol";
const SIGNAL_COMPLETION_RELIABILITY = "completion_reliability";

/**
 * Emit the v0 quality observations for ONE verified+recorded completion and refold
 * the affected profiles (#46, §8 v0). For each emitted dimension we run ONE
 * serialized transaction that:
 *   1. takes a per-(participant, dimension) `lockProfile` lock;
 *   2. `appendObservationIfNew(...)` keyed by `(completionId, dimension)` (idempotent);
 *   3. ALWAYS recomputes the profile from the FULL log and upserts it (self-healing,
 *      idempotent on replay) — committing append + upsert together.
 *
 * The v0 dimensions (the only ones derivable from a SINGLE completion's existing
 * fields, §8 v0):
 *
 *  1. attentive_deliberateness — response-time z vs the study's distribution. ONLY
 *     past warmup (`count >= RESPONSE_TIME_WARMUP_MIN && stddev > 0`); pre-warmup we
 *     write NOTHING (never a noisy signal from an unstable baseline — #45). Signal =
 *     `attentiveDeliberatenessSignal(z)` (graded, fast-penalty only).
 *  2. protocol_adherence — value 1. A RECORDED completion cleared every hard gate
 *     (attention pass + checksum + valid arm + dedup); reaching this code path means
 *     those passed, so protocol adherence is satisfied for this completion.
 *  3. reliability — value 1. An issued attempt was carried through to a completion
 *     (issued → completed), the show-up signal.
 *
 * WEIGHT = 1 for every dimension: every recorded completion cleared all HARD gates
 * (fraud-flagged attempts reject UPSTREAM in `verifyCompletion` and never reach here),
 * so there is no fraud down-weight to apply. The #44 reliability-weight machinery
 * stays ready for future soft / operator re-flag signals; it just has nothing to
 * down-weight on the clean post-commit path.
 *
 * DEFERRED (emit nothing — they need data this one completion doesn't carry):
 *  - identity_confidence — cross-completion phone/vpa/device uniqueness + payout
 *    anomalies; not derivable from a single completion. (v1 / fraud-system seam.)
 *  - language_comfort_ta / language_comfort_en — NLP on the open-text payload +
 *    per-language buyer labels; no text analysis here. (v1.)
 *  - expressive_richness — open-text specificity/coherence (payload NLP). (v1.)
 *  - local_context_salience — performance on local cultural tasks / buyer labels;
 *    no such signal on a generic completion. (v1.)
 *  - device_session_stability — cross-completion abandonment / checksum-miss /
 *    expiry history; a single SUCCESS carries no instability signal. (v1.)
 *  - experimental_neutrality — arm-balance across many completions; structural, not
 *    per-completion. (v1.)
 */
export async function recordCompletionQualitySignals(
  input: RecordCompletionQualityInput,
  deps: RecordCompletionQualityDeps,
): Promise<RecordCompletionQualityResult> {
  const { participantId, studyId, attemptId, completionId, durationS } = input;
  const now = deps.now();
  const emitted: EmittedDimension[] = [];

  // --- 1. attentive_deliberateness (response-time z), warmup-gated -----------
  const stats = await deps.getStudyResponseTimeStats(studyId);
  if (stats.count >= RESPONSE_TIME_WARMUP_MIN && stats.stddev > 0) {
    const z = responseTimeZScore(durationS, stats);
    const value = attentiveDeliberatenessSignal(z);
    await emit({
      dimension: "attentive_deliberateness",
      signalKind: SIGNAL_RESPONSE_TIME_Z,
      value,
      metadata: {
        z,
        mean: stats.mean,
        stddev: stats.stddev,
        count: stats.count,
      },
    });
  }
  // Pre-warmup (or degenerate stddev): SKIP — write nothing, never a noisy signal.

  // --- 2. protocol_adherence (recorded ⇒ all hard gates passed) --------------
  await emit({
    dimension: "protocol_adherence",
    signalKind: SIGNAL_COMPLETION_PROTOCOL,
    value: 1,
    metadata: {},
  });

  // --- 3. reliability (issued → completed) -----------------------------------
  await emit({
    dimension: "reliability",
    signalKind: SIGNAL_COMPLETION_RELIABILITY,
    value: 1,
    metadata: {},
  });

  return { emitted };

  // ONE serialized transaction per dimension: lock → idempotent append → ALWAYS
  // refold the full log → upsert (atomic + self-healing — see the module doc).
  async function emit(args: {
    dimension: QualityDimension;
    signalKind: string;
    value: number;
    metadata: Record<string, unknown>;
  }): Promise<void> {
    const appendInput: AppendQualityObservationInput = {
      participantId,
      studyId,
      attemptId,
      completionId,
      dimension: args.dimension,
      signalKind: args.signalKind,
      value: args.value,
      weight: 1,
      observedAt: now,
      metadata: args.metadata,
    };
    const appended = await deps.quality.transaction(async (tx) => {
      // Serialize concurrent same-key emits: each waits for the prior to commit,
      // then sees its observation in the log below (no last-writer-wins).
      await tx.lockProfile(participantId, args.dimension);
      // Idempotent insert — null on a replay (the (completion, dimension) row exists).
      const row = await tx.appendObservationIfNew(appendInput);
      // ALWAYS refold the WHOLE append-only log (the source of truth) from the
      // neutral prior and upsert the derived cache — even on a replay no-op. This
      // re-derives the identical profile (idempotent) and HEALS any drift a prior
      // partial failure left behind. Atomic with the append: if this throws, the
      // append rolls back too, so no orphan observation is ever committed.
      const log = await tx.listObservations(participantId, args.dimension);
      const posterior = recomputeProfileFromObservations(log, args.dimension);
      await tx.upsertProfile({
        participantId,
        dimension: args.dimension,
        mean: posterior.mean,
        confidence: posterior.confidence,
        alpha: posterior.alpha,
        beta: posterior.beta,
        traitMean: posterior.traitMean,
        recentMean: posterior.recentMean,
        lastObservedAt: posterior.lastObservedAt,
      });
      // `appended` = "a NEW row landed" (false on a replay no-op).
      return row !== null;
    });
    emitted.push({
      dimension: args.dimension,
      signalKind: args.signalKind,
      value: args.value,
      appended,
    });
  }
}
