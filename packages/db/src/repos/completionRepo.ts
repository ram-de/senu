import { eq } from "drizzle-orm";
import type {
  CompletionServiceDeps,
  FraudKind,
  PayoutRecord,
} from "@senu/core";
import type { SenuDatabase } from "../client.js";
import { attempts, completions, fraudFlags, payouts } from "../schema.js";

/**
 * Drizzle-backed CompletionServiceDeps. The payout insert is idempotent on
 * `idempotency_key` (the completion token, A6): on conflict it does nothing and
 * we read the existing row back, so the same token twice yields exactly one
 * payout row.
 */
export function createCompletionRepo(db: SenuDatabase): CompletionServiceDeps {
  return {
    async recordCompletion(input) {
      const [row] = await db
        .insert(completions)
        .values({
          attemptId: input.attemptId,
          payloadChecksum: input.payloadChecksum,
          durationS: input.durationS,
          attentionPass: input.attentionPass,
          arm: input.arm,
          rawPayload: input.rawPayload,
        })
        .returning({ id: completions.id, attemptId: completions.attemptId });
      if (!row) throw new Error("failed to insert completion");
      return { id: row.id, attemptId: row.attemptId, token: input.token };
    },

    async markAttemptCompleted(attemptId) {
      await db
        .update(attempts)
        .set({ status: "completed", completedAt: new Date() })
        .where(eq(attempts.id, attemptId));
    },

    async enqueuePayout(input) {
      const inserted = await db
        .insert(payouts)
        .values({
          completionId: input.completionId,
          participantId: input.participantId,
          amountPaise: input.amountPaise,
          idempotencyKey: input.idempotencyKey,
          state: "created",
        })
        .onConflictDoNothing({ target: payouts.idempotencyKey })
        .returning();

      if (inserted[0]) {
        return { payout: toPayoutRecord(inserted[0]), created: true };
      }

      // Conflict: the payout already exists for this token — return it.
      const [existing] = await db
        .select()
        .from(payouts)
        .where(eq(payouts.idempotencyKey, input.idempotencyKey));
      if (!existing) throw new Error("payout idempotency conflict but no row");
      return { payout: toPayoutRecord(existing), created: false };
    },

    async flagFraud(attemptId, kind: FraudKind) {
      await db.insert(fraudFlags).values({ attemptId, kind });
    },
  };
}

function toPayoutRecord(row: typeof payouts.$inferSelect): PayoutRecord {
  return {
    id: row.id,
    completionId: row.completionId,
    participantId: row.participantId,
    amountPaise: row.amountPaise,
    state: row.state,
    utr: row.utr,
    idempotencyKey: row.idempotencyKey,
  };
}
