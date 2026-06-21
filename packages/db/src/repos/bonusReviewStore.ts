import { eq } from "drizzle-orm";
import type { BonusReviewStore } from "@senu/core";
import type { SenuDatabase } from "../client.js";
import { attempts, bonusReviews, completions, fraudFlags } from "../schema.js";

/**
 * Drizzle-backed BonusReviewStore (build #7). Persists the immutable operator
 * audit (Approve-bonus / Re-flag) and, on a re-flag, raises a fraud flag against
 * the completion's attempt so the completion surfaces in the #8 review queue.
 */
export function createBonusReviewStore(db: SenuDatabase): BonusReviewStore {
  return {
    async recordReview(input) {
      await db.insert(bonusReviews).values({
        completionId: input.completionId,
        action: input.action,
        operator: input.operator,
        note: input.note,
      });
    },

    async flagForReview(completionId, kind) {
      // Resolve the completion's attempt to bind the fraud flag (flags key off
      // attempt_id). A re-flag is an operator-driven quality flag, not an
      // auto-detected one — `velocity` is the closest existing kind for "operator
      // pushed this back for review".
      const [row] = await db
        .select({ attemptId: completions.attemptId })
        .from(completions)
        .where(eq(completions.id, completionId))
        .limit(1);
      if (!row) return;
      // Guard: only flag a real attempt.
      const [att] = await db
        .select({ id: attempts.id })
        .from(attempts)
        .where(eq(attempts.id, row.attemptId))
        .limit(1);
      if (!att) return;
      await db.insert(fraudFlags).values({ attemptId: row.attemptId, kind });
    },
  };
}
