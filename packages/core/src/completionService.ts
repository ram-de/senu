import { post } from "./ledger.js";
import type { LedgerStore } from "./repos.js";
import type {
  CompletionServiceDeps,
  PayoutRecord,
} from "./repos.js";
import type { NormalizedCompletion } from "./verifyCompletion.js";
import type { Queue } from "./providers/queue.js";

/**
 * Apply a verified completion (ARCHITECTURE.md A1/A4/A6):
 *   1. write the `completions` row,
 *   2. mark the attempt `completed`,
 *   3. `ledger.post` a COST txn (ref = token) recognizing the per-completion
 *      cost — debit cost book, credit payout-liability book,
 *   4. enqueue a payout idempotently keyed by the completion token — the same
 *      token twice yields exactly ONE payout row.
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
  ledger: LedgerStore;
  queue: Queue;
}

export interface ApplyCompletionResult {
  completionId: string;
  ledgerTxnId: string;
  payout: PayoutRecord;
  /** false when the payout already existed (idempotent replay). */
  payoutCreated: boolean;
}

export async function applyCompletion(
  input: ApplyCompletionInput,
  deps: ApplyCompletionDeps,
): Promise<ApplyCompletionResult> {
  const { normalized, amountPaise, accounts } = input;

  // 1. write completion row.
  const completion = await deps.completion.recordCompletion({
    attemptId: normalized.attemptId,
    token: normalized.token,
    payloadChecksum: normalized.payloadChecksum,
    durationS: normalized.durationS,
    attentionPass: normalized.attentionPass,
    arm: normalized.arm,
    rawPayload: normalized.rawPayload,
  });

  // 2. mark attempt completed.
  await deps.completion.markAttemptCompleted(normalized.attemptId);

  // 3. cost txn (ref = token). Debit cost (expense up), credit payout liability
  //    (we now owe the participant). Σdebits == Σcredits by construction.
  const posted = await post(deps.ledger, {
    kind: "completion_cost",
    ref: normalized.token,
    legs: [
      { accountId: accounts.cost, direction: "debit", amountPaise },
      { accountId: accounts.payout, direction: "credit", amountPaise },
    ],
  });

  // 4. enqueue payout idempotently keyed by the completion token (A6).
  const { payout, created } = await deps.completion.enqueuePayout({
    completionId: completion.id,
    participantId: normalized.participantId,
    amountPaise,
    idempotencyKey: normalized.token,
  });

  // Only enqueue provider work for a freshly-created payout; a replay must not
  // re-queue a second payout job.
  if (created) {
    await deps.queue.enqueue("payout.process", {
      payoutId: payout.id,
      idempotencyKey: normalized.token,
    });
  }

  return {
    completionId: completion.id,
    ledgerTxnId: posted.txnId,
    payout,
    payoutCreated: created,
  };
}
