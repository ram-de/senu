import { postInTx } from "./ledger.js";
import type {
  CostAccountIds,
  PayoutRecord,
  PayoutState,
  PayoutStore,
  PayoutTx,
  SettlementAccountIds,
} from "./repos.js";
import type { PayoutProvider } from "./providers/payout.js";

/**
 * Payout state machine + reconciler (build #4 — the money-OUT engine).
 *
 * STATES (ARCHITECTURE.md A3 #3): created → processing → paid | failed | reversed.
 *  - `created`    — `applyCompletion` wrote the payout + a ledger COST txn that
 *                   credited the payout-liability account. No provider call yet.
 *  - `processing` — we've called `provider.createPayout` (keyed by the completion
 *                   token, A6) and persisted its providerRef. Terminal states
 *                   arrive ASYNC via webhook + reconciler — never synchronously.
 *  - `paid`       — provider confirmed (UTR present). We post the SETTLEMENT txn
 *                   that clears the liability against cash/bank-out.
 *  - `failed` /   — the money never left; we REVERSE the liability so the books
 *    `reversed`     balance and nothing is double-owed.
 *
 * IDEMPOTENCY (non-negotiable — real money):
 *  - token → provider idempotency key (A6): same token ⇒ same provider payout.
 *  - state guards: `processPayout` only acts on `created`; the terminal
 *    `applyTerminalTransition` only acts on `processing` and never advances
 *    backward, so a replayed webhook or a re-run reconciler is a clean no-op.
 */

export interface ProcessPayoutDeps {
  payouts: PayoutStore;
  provider: PayoutProvider;
  /**
   * Resolve the participant's destination fund-account handle for the provider.
   * The raw VPA is never persisted (A7); the edge resolves it to a provider
   * fund-account ref. The dev provider ignores the value.
   */
  resolveFundAccountRef(participantId: string): Promise<string>;
}

export type ProcessPayoutOutcome =
  | { status: "processed"; payout: PayoutRecord; providerRef: string }
  | { status: "noop"; reason: "not_found" | "not_processable"; state?: PayoutState };

/**
 * Drive a single payout `created → processing`.
 *
 * Idempotent by token + state guard: if the payout is not in `created` (already
 * processing / paid / failed / reversed, or missing) this is a NO-OP and makes
 * NO provider call — so re-processing the same payout never creates a second
 * RazorpayX payout and never double-pays. The `provider.createPayout` call is
 * keyed by the completion token (A6) as a second, provider-side guard.
 */
export async function processPayout(
  payoutId: string,
  deps: ProcessPayoutDeps,
): Promise<ProcessPayoutOutcome> {
  const payout = await deps.payouts.getById(payoutId);
  if (!payout) return { status: "noop", reason: "not_found" };
  if (payout.state !== "created") {
    return { status: "noop", reason: "not_processable", state: payout.state };
  }

  const fundAccountRef = await deps.resolveFundAccountRef(payout.participantId);

  // A6: idempotency key = completion token. Even if two processors race past the
  // state read, the provider returns the SAME payout for the same key.
  const result = await deps.provider.createPayout({
    idempotencyKey: payout.idempotencyKey,
    amountPaise: payout.amountPaise,
    fundAccountRef,
    reference: payout.id,
  });

  // State guard at the DB: only advances a row still in `created`. If a racing
  // processor already moved it to `processing`, this returns false and we treat
  // the payout as already-processing (no error, no double-advance).
  const advanced = await deps.payouts.markProcessing(payout.id, result.providerRef);

  const fresh = (await deps.payouts.getById(payout.id)) ?? payout;
  return advanced
    ? { status: "processed", payout: fresh, providerRef: result.providerRef }
    : { status: "noop", reason: "not_processable", state: fresh.state };
}

// ---------------------------------------------------------------------------
// Terminal transitions + ledger settlement (A4)
// ---------------------------------------------------------------------------

/** A terminal payout state (arrives async via webhook or reconciler poll). */
export type TerminalPayoutState = "paid" | "failed" | "reversed";

export interface ApplyTerminalDeps {
  payouts: PayoutStore;
  accounts: SettlementAccountIds;
}

export type TerminalOutcome =
  | { status: "applied"; from: PayoutState; to: TerminalPayoutState }
  | {
      status: "noop";
      reason:
        | "not_found"
        | "already_terminal"
        | "not_processing"
        | "paid_without_utr";
      state?: PayoutState;
    };

/**
 * Apply a terminal transition AND post its ledger settlement atomically (A4).
 *
 * Legal source is `processing`. Idempotent + monotonic:
 *  - if the payout is already in the SAME terminal state ⇒ no-op (replay-safe).
 *  - if it is in a DIFFERENT terminal state ⇒ no-op (never advance backward / flip
 *    a paid payout to failed off a stale event).
 *  - if it is still `created` (provider somehow reported terminal before we
 *    recorded processing) ⇒ no-op `not_processing`; the reconciler retries.
 *
 * Settlement postings (the liability `applyCompletion` credited per completion):
 *  - paid:     DEBIT payout-liability, CREDIT cash/bank-out — the money actually
 *              left RazorpayX, so clear what we owed against the cash that funded
 *              it. A `paid` claim WITHOUT a UTR is held (no settlement) and the
 *              reconciler re-polls — UTR is the proof money moved.
 *  - failed /  LEDGER NO-OP. The money never left, so we post NOTHING: crediting
 *    reversed:  cash would book a phantom bank outflow (breaking reconciliation)
 *              and falsely clear the payable. The earned completion liability
 *              stays OUTSTANDING for retry / manual resolution; the payout row is
 *              terminal `failed`/`reversed` so ops can act. (The machine only
 *              allows `processing → reversed`, never `paid → reversed`, so there is
 *              never a prior cash settlement to unwind here.)
 *
 * Either both the state change and the (paid-only) ledger settlement commit, or
 * neither.
 */
export async function applyTerminalTransition(
  payoutId: string,
  to: TerminalPayoutState,
  utr: string | null,
  deps: ApplyTerminalDeps,
): Promise<TerminalOutcome> {
  return deps.payouts.transition(payoutId, async (current, tx) => {
    if (!current) return { status: "noop", reason: "not_found" } as TerminalOutcome;

    // Already terminal ⇒ replay / out-of-order event. No-op, never flip.
    if (
      current.state === "paid" ||
      current.state === "failed" ||
      current.state === "reversed"
    ) {
      return { status: "noop", reason: "already_terminal", state: current.state };
    }

    // The terminal transition is only legal from `processing`.
    if (current.state !== "processing") {
      return { status: "noop", reason: "not_processing", state: current.state };
    }

    // A `paid` claim without a UTR isn't proof the money moved — hold and let the
    // reconciler re-poll rather than settle blind against cash.
    if (to === "paid" && !utr) {
      return { status: "noop", reason: "paid_without_utr", state: current.state };
    }

    // Ledger settlement is posted ONLY for `paid` (money actually left). `failed`
    // and `reversed` are ledger no-ops — the earned liability stays outstanding.
    if (to === "paid") {
      await postSettlement(tx, current, deps.accounts);
    }
    await tx.setState(payoutId, to, to === "paid" ? utr : null);
    return { status: "applied", from: current.state, to };
  });
}

async function postSettlement(
  tx: PayoutTx,
  payout: PayoutRecord,
  accounts: SettlementAccountIds,
): Promise<void> {
  // Convention (ledger.ts): debit increases an account's signed balance, credit
  // decreases it. The cost txn CREDITED the payout-liability account (−amount).
  // On `paid` we DEBIT the liability (+amount) so the per-payout liability nets to
  // zero, and CREDIT cash (−amount) to record the real bank outflow that funded
  // it. This posting is reached only for `paid` (money genuinely left).
  await postInTx(tx, {
    kind: "payout_settlement",
    ref: payout.idempotencyKey,
    legs: [
      { accountId: accounts.payout, direction: "debit", amountPaise: payout.amountPaise },
      { accountId: accounts.cash, direction: "credit", amountPaise: payout.amountPaise },
    ],
  });
}

// ---------------------------------------------------------------------------
// Reconciler — the DURABLE backbone (build #6, closes the queue reliance)
// ---------------------------------------------------------------------------

export interface ReconcileDeps extends ProcessPayoutDeps, ApplyTerminalDeps {}

export interface ReconcileResult {
  /** `created` payouts swept and processed (provider-created this run). */
  swept: number;
  /** `processing` payouts polled. */
  polled: number;
  /** Of the polled, how many advanced to a terminal state this run. */
  settled: number;
  failed: number;
  reversed: number;
}

/**
 * Re-runnable reconciler. The post-commit queue enqueue is the FAST path; this is
 * the DURABLE guarantee that needs no new infra (no Redis):
 *
 *  (a) SWEEP — `created` payouts with no provider ref (a lost enqueue, a crash
 *      between commit and enqueue, or a brand-new payout) are processed via
 *      `processPayout`. Idempotent: a payout already advanced to `processing` by
 *      the fast path is skipped by the state guard.
 *  (b) POLL  — `processing` payouts are polled via `provider.getPayout`; when the
 *      provider reports a terminal state we apply it + post settlement via
 *      `applyTerminalTransition`. Idempotent + monotonic, so polling the same
 *      payout repeatedly (or racing the webhook) never double-settles.
 *
 * Triggered by `POST /api/payouts/reconcile` (internal/cron) and a CLI script.
 */
export async function reconcilePayouts(
  deps: ReconcileDeps,
  limit = 100,
): Promise<ReconcileResult> {
  const result: ReconcileResult = { swept: 0, polled: 0, settled: 0, failed: 0, reversed: 0 };

  // (a) sweep created → processing.
  const created = await deps.payouts.listCreatedWithoutProviderRef(limit);
  for (const p of created) {
    const outcome = await processPayout(p.id, deps);
    if (outcome.status === "processed") result.swept += 1;
  }

  // (b) poll processing → terminal.
  const processing = await deps.payouts.listProcessing(limit);
  for (const p of processing) {
    if (!p.providerRef) continue; // shouldn't happen; guarded.
    result.polled += 1;
    const remote = await deps.provider.getPayout(p.providerRef);
    if (remote.state === "paid" || remote.state === "failed" || remote.state === "reversed") {
      const applied = await applyTerminalTransition(p.id, remote.state, remote.utr, deps);
      if (applied.status === "applied") {
        if (remote.state === "paid") result.settled += 1;
        else if (remote.state === "failed") result.failed += 1;
        else result.reversed += 1;
      }
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Effort-bonus operator actions (build #7) — Approve bonus + Re-flag
// ---------------------------------------------------------------------------

export interface BonusActionDeps {
  payouts: PayoutStore;
  /** cost + payout-liability accounts to recognize / un-recognize the bonus. */
  accounts: CostAccountIds;
}

export type ReleaseBonusOutcome =
  | { status: "released"; payout: PayoutRecord }
  | {
      status: "noop";
      reason: "not_found" | "not_bonus" | "already_released";
      state?: PayoutState;
    };

/**
 * APPROVE BONUS (operator action). Releases a `held` effort-bonus `held → created`
 * and recognizes its cost+liability in the SAME transaction (debit cost, credit
 * payout liability) — exactly the cost txn `applyCompletion` posts for a leg it
 * auto-releases. Recognizing the liability HERE (not at completion) is the ledger
 * correctness rule (A4): a held bonus may never be owed, so it carries NO ledger
 * backing until approval. After release the payout is a normal `created` row with
 * no provider ref — the durable reconciler (build #6) sweeps it to `processing`
 * and it settles like any payout. No cash leg is posted until it actually `paid`s.
 *
 * IDEMPOTENT (real money): only a `held` bonus is released. A bonus already in
 * `created`/`processing`/`paid` (a double-approve, or an already-auto-released
 * leg) is a clean no-op — the cost liability is recognized exactly once, so the
 * bonus can never be double-recognized or double-paid.
 */
export async function releaseBonus(
  payoutId: string,
  deps: BonusActionDeps,
): Promise<ReleaseBonusOutcome> {
  return deps.payouts.transition(payoutId, async (current, tx) => {
    if (!current) {
      return { status: "noop", reason: "not_found" } as ReleaseBonusOutcome;
    }
    if (current.leg !== "bonus") {
      return { status: "noop", reason: "not_bonus", state: current.state };
    }
    // Only a HELD bonus is releasable. Anything else is already recognized /
    // in-flight / settled ⇒ no-op (never double-recognize the liability).
    if (current.state !== "held") {
      return {
        status: "noop",
        reason: "already_released",
        state: current.state,
      };
    }

    // Recognize the bonus cost+liability now (mirrors applyCompletion's cost
    // txn). Σdebits == Σcredits by construction; no cash leg (money hasn't moved).
    await postInTx(tx, {
      kind: "bonus_cost",
      ref: current.idempotencyKey,
      legs: [
        { accountId: deps.accounts.cost, direction: "debit", amountPaise: current.amountPaise },
        { accountId: deps.accounts.payout, direction: "credit", amountPaise: current.amountPaise },
      ],
    });
    await tx.setState(payoutId, "created", null);
    return { status: "released", payout: { ...current, state: "created" } };
  });
}

export type ReflagBonusOutcome =
  | { status: "held"; from: PayoutState; reversedLiability: boolean }
  | {
      status: "noop";
      reason: "not_found" | "not_bonus" | "already_in_flight";
      state?: PayoutState;
    };

/**
 * RE-FLAG (operator action). Takes a completion the auto-checks passed and pushes
 * its effort-bonus back to the review queue by HOLDING the bonus. The caller also
 * records a `reflag` review + (optionally) a fraud flag so the completion surfaces
 * in the queue; this function owns only the bonus payout's money state.
 *
 * NO-CLAWBACK BOUNDARY (Phase 1): re-flag never reverses SETTLED money. It only
 * holds a bonus that has not yet been sent to the provider:
 *  - `held`    — already withheld ⇒ no-op-ish (stays held), no ledger change.
 *  - `created` — auto-released (liability recognized) but NOT yet processed: we
 *                pull it back to `held` AND REVERSE the recognized bonus
 *                liability (debit payout, credit cost) — no cash ever moved, so
 *                un-recognizing it is honest and keeps Σdebits == Σcredits.
 *  - `processing`/`paid`/`failed`/`reversed` — the bonus already left for the
 *    provider (or settled): we CANNOT hold it (no-clawback). Returns
 *    `already_in_flight`; the review is still recorded by the caller for audit.
 *
 * The BASE leg is never touched here — a participant who did the work keeps their
 * base pay; re-flag only gates the discretionary bonus.
 */
export async function reflagBonus(
  payoutId: string,
  deps: BonusActionDeps,
): Promise<ReflagBonusOutcome> {
  return deps.payouts.transition(payoutId, async (current, tx) => {
    if (!current) {
      return { status: "noop", reason: "not_found" } as ReflagBonusOutcome;
    }
    if (current.leg !== "bonus") {
      return { status: "noop", reason: "not_bonus", state: current.state };
    }

    if (current.state === "held") {
      // Already withheld — nothing to move, no ledger change.
      return { status: "held", from: "held", reversedLiability: false };
    }

    if (current.state === "created") {
      // Auto-released but unprocessed: reverse the recognized liability and hold.
      await postInTx(tx, {
        kind: "bonus_cost_reversal",
        ref: current.idempotencyKey,
        legs: [
          { accountId: deps.accounts.payout, direction: "debit", amountPaise: current.amountPaise },
          { accountId: deps.accounts.cost, direction: "credit", amountPaise: current.amountPaise },
        ],
      });
      await tx.setState(payoutId, "held", null);
      return { status: "held", from: "created", reversedLiability: true };
    }

    // processing / paid / failed / reversed — already sent to the provider or
    // settled. No-clawback: we never un-pay. The caller still records the review.
    return {
      status: "noop",
      reason: "already_in_flight",
      state: current.state,
    };
  });
}
