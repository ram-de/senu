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
  /**
   * The BASE payout in integer paise — the study's `pricePaise` (build #7). Auto-
   * released on a clean completion as today: a cost txn + a `created` payout that
   * the reconciler settles. (Back-compat: callers may pass the old single
   * `amountPaise` instead; it is read as the base when `basePaise` is absent.)
   */
  basePaise?: bigint;
  /** Deprecated alias for `basePaise` — the single per-completion amount. */
  amountPaise?: bigint;
  /**
   * The discretionary EFFORT-BONUS in integer paise (build #7, study `bonusPaise`).
   * 0/absent ⇒ no bonus leg. >0 ⇒ a second `bonus`-leg payout is created:
   *  - `bonusAutoRelease === true`  → recognized + enqueued like the base.
   *  - `bonusAutoRelease === false` → inserted `held` with NO ledger backing and
   *    NO enqueue; an operator must `Approve bonus` to release it.
   */
  bonusPaise?: bigint;
  /**
   * The auto-release predicate result (build #7), computed by the caller from the
   * existing quality signals (attention pass + duration floor + no fraud flag).
   * A clean + quality-ok completion auto-releases the bonus; a flagged one
   * withholds it to the operator. Only consulted when `bonusPaise > 0`.
   */
  bonusAutoRelease?: boolean;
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
  /** The BASE payout (auto-released on a clean completion, as today). */
  payout: PayoutRecord;
  /** false when the base payout already existed (idempotent replay). */
  payoutCreated: boolean;
  /**
   * The EFFORT-BONUS payout (build #7), or null when the study has no bonus. Its
   * `state` is `created` when auto-released, `held` when withheld for review.
   */
  bonusPayout: PayoutRecord | null;
  /** True when the bonus was auto-released (`created`), false when held. */
  bonusReleased: boolean;
}

export interface ApplyCompletionDuplicate {
  /** A concurrent request already produced the completion (P0-2). No payout
   * was created by THIS call; the transaction rolled back fully. */
  duplicate: true;
}

export type ApplyCompletionResult =
  | ApplyCompletionSuccess
  | ApplyCompletionDuplicate;

/** The bonus idempotency key — distinct from the base (`token`) so both legs
 * keep a unique key while staying derivable from the one token (A6). */
export function bonusIdempotencyKey(token: string): string {
  return `${token}:bonus`;
}

export async function applyCompletion(
  input: ApplyCompletionInput,
  deps: ApplyCompletionDeps,
): Promise<ApplyCompletionResult> {
  const { normalized, accounts } = input;
  // Back-compat: `amountPaise` is the legacy single-amount alias for the base.
  const basePaise = input.basePaise ?? input.amountPaise ?? 0n;
  const bonusPaise = input.bonusPaise ?? 0n;
  const hasBonus = bonusPaise > 0n;
  const bonusAutoRelease = input.bonusAutoRelease ?? false;

  // ---- ONE database transaction: all-or-nothing money mutation (P0-1) ----
  let committed:
    | {
        completionId: string;
        ledgerTxnId: string;
        payout: PayoutRecord;
        payoutCreated: boolean;
        bonusPayout: PayoutRecord | null;
        bonusCreated: boolean;
        bonusReleased: boolean;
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
          // #121: denormalize the study's repeat flag onto the row so the partial
          // unique index (WHERE allow_repeat_participants = false) excludes a
          // repeat-enabled study's rows. False for every default-off study, so the
          // one-completion-per-participant constraint is unchanged for them.
          allowRepeatParticipants: normalized.allowRepeatParticipants,
        },
      });

      // 2. mark attempt completed.
      await tx.markAttemptCompleted(normalized.attemptId);

      // 3. BASE cost txn (ref = token), folded into THIS transaction via postInTx.
      //    Debit cost (expense up), credit payout liability (we now owe the
      //    participant the base). Σdebits == Σcredits by construction.
      const posted = await postInTx(tx, {
        kind: "completion_cost",
        ref: normalized.token,
        legs: [
          { accountId: accounts.cost, direction: "debit", amountPaise: basePaise },
          { accountId: accounts.payout, direction: "credit", amountPaise: basePaise },
        ],
      });

      // 4. upsert the BASE payout idempotently keyed by the completion token (A6).
      const { payout, created } = await tx.enqueuePayout({
        completionId: completion.id,
        participantId: normalized.participantId,
        amountPaise: basePaise,
        idempotencyKey: normalized.token,
        leg: "base",
        state: "created",
      });

      // 5. EFFORT-BONUS leg (build #7), only when the study has a bonus.
      let bonusPayout: PayoutRecord | null = null;
      let bonusCreated = false;
      if (hasBonus) {
        if (bonusAutoRelease) {
          // Clean + quality-ok: recognize the bonus cost+liability and create a
          // `created` bonus payout that the reconciler settles (auto-release).
          await postInTx(tx, {
            kind: "bonus_cost",
            ref: bonusIdempotencyKey(normalized.token),
            legs: [
              { accountId: accounts.cost, direction: "debit", amountPaise: bonusPaise },
              { accountId: accounts.payout, direction: "credit", amountPaise: bonusPaise },
            ],
          });
          const res = await tx.enqueuePayout({
            completionId: completion.id,
            participantId: normalized.participantId,
            amountPaise: bonusPaise,
            idempotencyKey: bonusIdempotencyKey(normalized.token),
            leg: "bonus",
            state: "created",
          });
          bonusPayout = res.payout;
          bonusCreated = res.created;
        } else {
          // Flagged / borderline: WITHHOLD. Insert the bonus payout directly in
          // `held` with NO ledger entry (a held bonus is not yet owed — A4) and
          // NO enqueue. Only an operator `Approve bonus` recognizes + releases it.
          const res = await tx.enqueuePayout({
            completionId: completion.id,
            participantId: normalized.participantId,
            amountPaise: bonusPaise,
            idempotencyKey: bonusIdempotencyKey(normalized.token),
            leg: "bonus",
            state: "held",
          });
          bonusPayout = res.payout;
          bonusCreated = res.created;
        }
      }

      return {
        completionId: completion.id,
        ledgerTxnId: posted.txnId,
        payout,
        payoutCreated: created,
        bonusPayout,
        bonusCreated,
        bonusReleased: hasBonus && bonusAutoRelease,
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
  // Enqueue an AUTO-RELEASED bonus too (a held bonus is never enqueued — it has
  // no money state yet). A lost enqueue is recoverable: the reconciler sweeps a
  // `created` bonus with no provider ref, just like the base.
  if (
    committed.bonusPayout &&
    committed.bonusCreated &&
    committed.bonusReleased
  ) {
    await deps.queue.enqueue("payout.process", {
      payoutId: committed.bonusPayout.id,
      idempotencyKey: bonusIdempotencyKey(normalized.token),
    });
  }

  return {
    duplicate: false,
    completionId: committed.completionId,
    ledgerTxnId: committed.ledgerTxnId,
    payout: committed.payout,
    payoutCreated: committed.payoutCreated,
    bonusPayout: committed.bonusPayout,
    bonusReleased: committed.bonusReleased,
  };
}
