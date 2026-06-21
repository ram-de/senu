import { postInTx } from "./ledger.js";
import { DuplicateCompletionError } from "./repos.js";
import type {
  CompletionServiceDeps,
  PayoutRecord,
} from "./repos.js";
import type { NormalizedCompletion } from "./verifyCompletion.js";
import type { Queue } from "./providers/queue.js";

/**
 * Apply a verified completion (ARCHITECTURE.md A1/A4/A6).
 *
 * P0-1 — ATOMICITY. The four money writes
 *   1. write the `completions` row,
 *   2. mark the attempt `completed`,
 *   3. `ledger.post` a COST txn (ref = token) — debit cost, credit payout
 *      liability,
 *   4. upsert a payout idempotently keyed by the completion token,
 * run inside ONE database transaction (`store.transaction`). Either all four
 * commit or none do, so we can never end up "verified but never paid" or
 * "ledger liability with no payout" after a mid-mutation crash.
 *
 * The QUEUE enqueue is intentionally OUTSIDE the transaction: a queue cannot be
 * rolled back. We enqueue only AFTER the DB commit. Because payout creation is
 * idempotent by token, a crash/failure in that post-commit enqueue is
 * recoverable: the payout row exists in state `created` with no queued job, and
 * the payout state-machine reconciler (ticket #6) sweeps `created` payouts that
 * have no in-flight job and (re)enqueues them. So a lost enqueue delays a payout
 * but never loses or double-pays it.
 *
 * P0-2 — RACE-SAFE DEDUP. The completion insert carries denormalized
 * (participant_id, study_id) columns guarded by a UNIQUE constraint. A
 * concurrent duplicate that beat the read-before-write guard in
 * `verifyCompletion` hits that constraint; we catch it, roll the transaction
 * back, and return a `duplicate_completion` outcome with NO payout.
 *
 * Pure orchestration: all IO via injected deps. Caller (the webhook route) has
 * already run `verifyCompletion` and passes its `normalized` result here.
 */

export interface LedgerAccountIds {
  /** Cost book account: the expense Senu recognizes per completion. */
  cost: string;
  /** Payout book account: the liability owed to the participant until paid. */
  payout: string;
}

export interface ApplyCompletionInput {
  normalized: NormalizedCompletion;
  /** Per-completion price/payout in integer paise. */
  amountPaise: bigint;
  accounts: LedgerAccountIds;
}

export interface ApplyCompletionDeps {
  completion: CompletionServiceDeps;
  queue: Queue;
}

export interface ApplyCompletionSuccess {
  duplicate: false;
  completionId: string;
  ledgerTxnId: string;
  payout: PayoutRecord;
  /** false when the payout already existed (idempotent replay). */
  payoutCreated: boolean;
}

export interface ApplyCompletionDuplicate {
  /** A concurrent request already produced the completion (P0-2). No payout
   * was created by THIS call; the transaction rolled back fully. */
  duplicate: true;
}

export type ApplyCompletionResult =
  | ApplyCompletionSuccess
  | ApplyCompletionDuplicate;

export async function applyCompletion(
  input: ApplyCompletionInput,
  deps: ApplyCompletionDeps,
): Promise<ApplyCompletionResult> {
  const { normalized, amountPaise, accounts } = input;

  // ---- ONE database transaction: all-or-nothing money mutation (P0-1) ----
  let committed:
    | {
        completionId: string;
        ledgerTxnId: string;
        payout: PayoutRecord;
        payoutCreated: boolean;
      }
    | null = null;

  try {
    committed = await deps.completion.store.transaction(async (tx) => {
      // 1. write completion row (with denormalized dedup columns). Throws
      //    DuplicateCompletionError on the UNIQUE(participant, study) clash.
      const completion = await tx.recordCompletion({
        attemptId: normalized.attemptId,
        token: normalized.token,
        payloadChecksum: normalized.payloadChecksum,
        durationS: normalized.durationS,
        attentionPass: normalized.attentionPass,
        arm: normalized.arm,
        rawPayload: normalized.rawPayload,
        dedup: {
          participantId: normalized.participantId,
          studyId: normalized.studyId,
          deviceFingerprint: normalized.deviceFingerprint,
          token: normalized.token,
        },
      });

      // 2. mark attempt completed.
      await tx.markAttemptCompleted(normalized.attemptId);

      // 3. cost txn (ref = token), folded into THIS transaction via postInTx.
      //    Debit cost (expense up), credit payout liability (we now owe the
      //    participant). Σdebits == Σcredits by construction.
      const posted = await postInTx(tx, {
        kind: "completion_cost",
        ref: normalized.token,
        legs: [
          { accountId: accounts.cost, direction: "debit", amountPaise },
          { accountId: accounts.payout, direction: "credit", amountPaise },
        ],
      });

      // 4. upsert payout idempotently keyed by the completion token (A6).
      const { payout, created } = await tx.enqueuePayout({
        completionId: completion.id,
        participantId: normalized.participantId,
        amountPaise,
        idempotencyKey: normalized.token,
      });

      return {
        completionId: completion.id,
        ledgerTxnId: posted.txnId,
        payout,
        payoutCreated: created,
      };
    });
  } catch (err) {
    // A race lost to a concurrent completion: the transaction rolled back, so
    // no completion / attempt-status / ledger / payout change persisted. Report
    // a clean duplicate outcome rather than a 500 (P0-2).
    if (err instanceof DuplicateCompletionError) {
      return { duplicate: true };
    }
    throw err;
  }

  // ---- AFTER commit: enqueue provider work (NOT rollback-able) -----------
  // Only enqueue for a freshly-created payout; a replay must not re-queue.
  // A failure here leaves a `created` payout with no job — recoverable by the
  // payout state-machine reconciler (ticket #6), which sweeps such payouts.
  if (committed.payoutCreated) {
    await deps.queue.enqueue("payout.process", {
      payoutId: committed.payout.id,
      idempotencyKey: normalized.token,
    });
  }

  return {
    duplicate: false,
    completionId: committed.completionId,
    ledgerTxnId: committed.ledgerTxnId,
    payout: committed.payout,
    payoutCreated: committed.payoutCreated,
  };
}
