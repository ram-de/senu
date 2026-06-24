import { eq, sql } from "drizzle-orm";
import {
  DuplicateCompletionError,
  type CompletionServiceDeps,
  type CompletionStore,
  type CompletionTx,
  type FraudKind,
  type LedgerLeg,
  type PayoutRecord,
} from "@senu/core";
import type { SenuDatabase } from "../client.js";
import {
  attempts,
  completions,
  fraudFlags,
  ledgerBalances,
  ledgerEntries,
  ledgerTxns,
  payouts,
} from "../schema.js";

/**
 * Drizzle-backed CompletionServiceDeps (ARCHITECTURE.md A1/A4/A6).
 *
 * P0-1 — `store.transaction(fn)` opens ONE real Postgres transaction. All four
 * money writes — the completion row, the attempt-status update, the ledger cost
 * txn, and the payout upsert — happen inside it, so a crash mid-mutation rolls
 * back atomically. The queue enqueue is done by `applyCompletion` AFTER commit.
 *
 * P0-2 — the completion insert carries denormalized (participant_id, study_id,
 * device_fingerprint, token) columns. A UNIQUE(participant_id, study_id)
 * constraint makes the DB the dedup arbiter; a concurrent duplicate raises a
 * unique violation which we translate into `DuplicateCompletionError` so
 * `applyCompletion` can return a clean `duplicate` outcome (no payout).
 *
 * The payout insert is idempotent on `idempotency_key` (the completion token):
 * on conflict it does nothing and we read the existing row back.
 */
export function createCompletionRepo(db: SenuDatabase): CompletionServiceDeps {
  const store: CompletionStore = {
    async transaction<T>(fn: (tx: CompletionTx) => Promise<T>): Promise<T> {
      return db.transaction(async (txdb) => {
        const tx: CompletionTx = {
          async recordCompletion(input) {
            // #121 STICKY-ARM, RACE-SAFE (codex P0). For a non-repeat study the partial
            // unique index (participant_id, study_id) already serializes the single
            // completion, so the sticky invariant is free. A REPEAT study has NO such
            // index (by design — it must allow many completions), so two concurrent
            // starts can mint two valid attempts and an external/Mode-A task can submit
            // them with DIFFERENT declared arms; the pre-insert check in verifyCompletion
            // runs OUTSIDE this transaction and could let both pass. We close that hole
            // HERE, atomically: take a per-(participant, study) ADVISORY XACT LOCK (auto-
            // released at commit/rollback), then re-read the participant's FIRST recorded
            // arm INSIDE the transaction. A second concurrent completer blocks on the
            // lock until the first commits, then sees its arm and is rejected on mismatch.
            // This makes the completion AUTHORITY the structural guarantor of "one person,
            // one arm" even for uncapped repeat studies. Non-repeat path: untouched.
            const isRepeat = input.dedup.allowRepeatParticipants ?? false;
            if (isRepeat && input.arm !== null) {
              const lockKey = `${input.dedup.participantId}:${input.dedup.studyId}`;
              await txdb.execute(
                sql`select pg_advisory_xact_lock(hashtext(${lockKey}))`,
              );
              const [priorRow] = await txdb
                .select({ arm: completions.arm })
                .from(completions)
                .where(
                  sql`${completions.participantId} = ${input.dedup.participantId} and ${completions.studyId} = ${input.dedup.studyId} and ${completions.arm} is not null`,
                )
                .orderBy(completions.verifiedAt)
                .limit(1);
              if (priorRow && priorRow.arm !== null && priorRow.arm !== input.arm) {
                // The participant already has a recorded arm for this study and this
                // completion declares a different one — refuse it (rolled back, NO
                // payout). Reuses DuplicateCompletionError: from the money path's view
                // this is a rejected completion with no ledger/payout effect, exactly
                // like a duplicate. (Sequential mismatches are caught earlier with the
                // cleaner `arm_mismatch` reason; this is the concurrency backstop.)
                throw new DuplicateCompletionError();
              }
            }
            let inserted;
            try {
              inserted = await txdb
                .insert(completions)
                .values({
                  attemptId: input.attemptId,
                  participantId: input.dedup.participantId,
                  studyId: input.dedup.studyId,
                  deviceFingerprint: input.dedup.deviceFingerprint,
                  token: input.dedup.token,
                  // #121: denormalize the study's repeat flag so the partial unique
                  // index (WHERE allow_repeat_participants = false) covers exactly the
                  // non-repeat rows. Absent ⇒ false (the column default), so existing
                  // callers/fakes keep the one-completion-per-participant constraint.
                  allowRepeatParticipants:
                    input.dedup.allowRepeatParticipants ?? false,
                  payloadChecksum: input.payloadChecksum,
                  durationS: input.durationS,
                  attentionPass: input.attentionPass,
                  arm: input.arm,
                  rawPayload: input.rawPayload,
                })
                .returning({
                  id: completions.id,
                  attemptId: completions.attemptId,
                });
            } catch (err) {
              if (isUniqueViolation(err)) {
                // UNIQUE(participant_id, study_id) — or the attempt_id unique —
                // tripped by a concurrent completion (P0-2). Translate so the
                // service rolls back and reports `duplicate_completion`.
                throw new DuplicateCompletionError();
              }
              throw err;
            }
            const row = inserted[0];
            if (!row) throw new Error("failed to insert completion");
            return { id: row.id, attemptId: row.attemptId, token: input.token };
          },

          async markAttemptCompleted(attemptId) {
            await txdb
              .update(attempts)
              .set({ status: "completed", completedAt: new Date() })
              .where(eq(attempts.id, attemptId));
          },

          async enqueuePayout(input) {
            const insertedPayout = await txdb
              .insert(payouts)
              .values({
                completionId: input.completionId,
                participantId: input.participantId,
                amountPaise: input.amountPaise,
                idempotencyKey: input.idempotencyKey,
                // Build #7: leg + initial state (a withheld bonus inserts `held`).
                leg: input.leg ?? "base",
                state: input.state ?? "created",
              })
              .onConflictDoNothing({ target: payouts.idempotencyKey })
              .returning();

            if (insertedPayout[0]) {
              return { payout: toPayoutRecord(insertedPayout[0]), created: true };
            }

            // Conflict: the payout already exists for this token — return it.
            const [existing] = await txdb
              .select()
              .from(payouts)
              .where(eq(payouts.idempotencyKey, input.idempotencyKey));
            if (!existing) {
              throw new Error("payout idempotency conflict but no row");
            }
            return { payout: toPayoutRecord(existing), created: false };
          },

          // Ledger ops — write through the SAME Postgres transaction (A4).
          async insertTxn(input) {
            const [row] = await txdb
              .insert(ledgerTxns)
              .values({ kind: input.kind, ref: input.ref })
              .returning({ id: ledgerTxns.id });
            if (!row) throw new Error("failed to insert ledger txn");
            return { id: row.id };
          },
          async insertEntries(
            txnId: string,
            legs: LedgerLeg[],
            currency: string,
          ) {
            await txdb.insert(ledgerEntries).values(
              legs.map((leg) => ({
                txnId,
                accountId: leg.accountId,
                direction: leg.direction,
                amountPaise: leg.amountPaise,
                currency,
              })),
            );
          },
          async bumpBalance(accountId: string, delta: bigint) {
            await txdb
              .insert(ledgerBalances)
              .values({ accountId, amountPaise: delta })
              .onConflictDoUpdate({
                target: ledgerBalances.accountId,
                set: {
                  amountPaise: sql`${ledgerBalances.amountPaise} + ${delta}`,
                },
              });
          },
          async getBalance(accountId: string) {
            const [row] = await txdb
              .select({ amountPaise: ledgerBalances.amountPaise })
              .from(ledgerBalances)
              .where(eq(ledgerBalances.accountId, accountId));
            return row?.amountPaise ?? 0n;
          },
        };

        return fn(tx);
      });
    },
  };

  return {
    store,
    async flagFraud(attemptId, kind: FraudKind) {
      await db.insert(fraudFlags).values({ attemptId, kind });
    },
  };
}

/** Postgres unique-violation SQLSTATE is 23505 (surfaced by `pg` as `.code`). */
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "23505"
  );
}

function toPayoutRecord(row: typeof payouts.$inferSelect): PayoutRecord {
  return {
    id: row.id,
    completionId: row.completionId,
    participantId: row.participantId,
    amountPaise: row.amountPaise,
    state: row.state,
    leg: row.leg,
    utr: row.utr,
    idempotencyKey: row.idempotencyKey,
  };
}
