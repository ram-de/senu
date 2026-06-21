import {
  releaseBonus,
  reflagBonus,
  type BonusActionDeps,
} from "./payoutService.js";
import type { CostAccountIds, FraudKind, PayoutRecord, PayoutStore } from "./repos.js";
import type { Queue } from "./providers/queue.js";

/**
 * Operator effort-bonus actions (build #7) — the two console-button orchestrations
 * over the money state machine + an audit trail. Pure w.r.t. IO via injected
 * seams, so they are unit-testable with the in-memory PayoutStore fake.
 *
 *  - APPROVE BONUS: release a `held` bonus (recognize cost+liability, `held →
 *    created`) and enqueue it so the reconciler settles it like any payout. Only
 *    THEN can it ever render payout-green (when it actually `paid`s, §9).
 *  - RE-FLAG: push a clean completion back to the review queue — HOLD the
 *    (unpaid) bonus and record a review (+ optionally a fraud flag). Never claws
 *    back already-`paid` base money (Phase-1 boundary); the base leg is untouched.
 */

export type BonusReviewAction = "approve_bonus" | "reflag";

export interface RecordBonusReviewInput {
  completionId: string;
  action: BonusReviewAction;
  operator: string;
  note: string | null;
}

/** IO seam for the bonus-review audit + the optional re-flag fraud flag. */
export interface BonusReviewStore {
  /** Append an immutable audit row for an operator action. */
  recordReview(input: RecordBonusReviewInput): Promise<void>;
  /**
   * Flag the completion's attempt for review on re-flag (#8 queue). Optional:
   * implementations may no-op if they surface re-flags from the audit alone.
   */
  flagForReview(completionId: string, kind: FraudKind): Promise<void>;
}

export interface BonusOperatorDeps extends BonusActionDeps {
  payouts: PayoutStore;
  reviews: BonusReviewStore;
  queue: Queue;
}

export interface ApproveBonusInput {
  completionId: string;
  operator: string;
  note?: string | null;
}

export type ApproveBonusResult =
  | { ok: true; released: boolean; bonusPayout: PayoutRecord }
  | {
      ok: false;
      reason: "no_bonus" | "already_released";
      state?: string | undefined;
    };

/**
 * APPROVE BONUS. Idempotent + audited. Releases a `held` bonus and enqueues it;
 * an already-released/settled bonus is a clean no-op (never double-pays). The
 * audit row is recorded on a genuine release only — a no-op approve adds no audit
 * noise and, crucially, never re-enqueues a bonus that is already in flight.
 */
export async function approveBonus(
  input: ApproveBonusInput,
  deps: BonusOperatorDeps,
): Promise<ApproveBonusResult> {
  const bonus = await deps.payouts.getBonusByCompletion(input.completionId);
  if (!bonus) return { ok: false, reason: "no_bonus" };

  const outcome = await releaseBonus(bonus.id, {
    payouts: deps.payouts,
    accounts: deps.accounts,
  });

  if (outcome.status === "noop") {
    if (outcome.reason === "already_released") {
      return { ok: false, reason: "already_released", state: outcome.state };
    }
    return { ok: false, reason: "no_bonus" };
  }

  // Recognized + released: audit, then enqueue so the reconciler settles it.
  // The bonus payout's own idempotency key (`<token>:bonus`) keys the job.
  await deps.reviews.recordReview({
    completionId: input.completionId,
    action: "approve_bonus",
    operator: input.operator,
    note: input.note ?? null,
  });
  await deps.queue.enqueue("payout.process", {
    payoutId: bonus.id,
    idempotencyKey: bonus.idempotencyKey,
  });

  return { ok: true, released: true, bonusPayout: outcome.payout };
}

export interface ReflagInput {
  completionId: string;
  operator: string;
  note?: string | null;
}

export type ReflagResult =
  | { ok: true; bonusHeld: boolean; reversedLiability: boolean }
  | {
      ok: false;
      reason: "no_bonus" | "already_in_flight";
      state?: string | undefined;
    };

/**
 * RE-FLAG. Holds the (unpaid) bonus and records a `reflag` review + a velocity
 * fraud flag so the completion surfaces in the queue. NO-CLAWBACK: if the bonus
 * has already left for the provider (`processing`/`paid`/…), it cannot be held —
 * we still record the review for audit but report `already_in_flight`. The base
 * leg is never touched (a participant who did the work keeps their base pay).
 */
export async function reflagCompletion(
  input: ReflagInput,
  deps: BonusOperatorDeps,
): Promise<ReflagResult> {
  const bonus = await deps.payouts.getBonusByCompletion(input.completionId);
  if (!bonus) {
    // No bonus to hold (base-only study). Still record the review for audit.
    await deps.reviews.recordReview({
      completionId: input.completionId,
      action: "reflag",
      operator: input.operator,
      note: input.note ?? null,
    });
    await deps.reviews.flagForReview(input.completionId, "velocity");
    return { ok: false, reason: "no_bonus" };
  }

  const outcome = await reflagBonus(bonus.id, {
    payouts: deps.payouts,
    accounts: deps.accounts,
  });

  // Always record the review + queue flag (the operator acted, regardless of
  // whether the bonus was holdable — the no-clawback case is still an audited
  // decision the queue must show).
  await deps.reviews.recordReview({
    completionId: input.completionId,
    action: "reflag",
    operator: input.operator,
    note: input.note ?? null,
  });
  await deps.reviews.flagForReview(input.completionId, "velocity");

  if (outcome.status === "held") {
    return {
      ok: true,
      bonusHeld: true,
      reversedLiability: outcome.reversedLiability,
    };
  }
  if (outcome.reason === "already_in_flight") {
    return { ok: false, reason: "already_in_flight", state: outcome.state };
  }
  return { ok: false, reason: "no_bonus" };
}
