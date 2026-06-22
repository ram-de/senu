import {
  applyCompletion,
  recordCompletionQualitySignals,
  shouldAutoReleaseBonus,
  verifyCompletion,
  type ApplyCompletionDeps,
  type LedgerAccountIds,
  type RecordCompletionQualityDeps,
  type VerifyCompletionDeps,
} from "@senu/core";

/**
 * Pure completion-webhook handler (ARCHITECTURE.md A1). This is the ONLY
 * payout/data authority: it runs `verifyCompletion` then, only on success,
 * `applyCompletion`. A bad signature or any failed check returns 4xx with the
 * reason and writes NO row and enqueues NO payout. Success returns 200.
 *
 * Kept free of Next.js types so it is unit-testable with in-memory fakes and no
 * DB/network. `route.ts` adapts the real `Request` and wires Drizzle-backed deps.
 */

export const SIGNATURE_HEADER = "x-senu-signature";

export interface CompletionHandlerDeps {
  verify: VerifyCompletionDeps;
  apply: ApplyCompletionDeps;
  /** The BASE per-completion payout in integer paise (study `pricePaise`). */
  amountPaise: bigint;
  /**
   * The discretionary EFFORT-BONUS in integer paise (build #7, study
   * `bonusPaise`). 0/absent ⇒ no bonus leg. A clean + quality-ok completion
   * auto-releases it; a borderline one withholds it to the operator queue.
   */
  bonusPaise?: bigint;
  /** Ledger account ids for the cost txn. */
  accounts: LedgerAccountIds;
  now?: () => Date;
  /**
   * BEST-EFFORT respondent-quality emission (#46), run AFTER a non-duplicate
   * `applyCompletion` success, wrapped in try/catch so a quality error can NEVER
   * roll back or block the payout (mirrors the post-commit queue enqueue). OMIT to
   * disable quality emission entirely (tests/fakes that don't exercise it). The
   * deps' `now` is supplied by the handler from `deps.now` for clock consistency.
   */
  quality?: Omit<RecordCompletionQualityDeps, "now">;
}

export interface HandlerRequest {
  rawBody: string;
  signature: string | null;
}

export interface HandlerResponse {
  status: number;
  body: Record<string, unknown>;
}

export async function handleCompletion(
  req: HandlerRequest,
  deps: CompletionHandlerDeps,
): Promise<HandlerResponse> {
  if (!req.signature) {
    return { status: 400, body: { ok: false, reason: "missing_signature" } };
  }

  const verified = await verifyCompletion(
    {
      rawBody: req.rawBody,
      signature: req.signature,
      ...(deps.now ? { now: deps.now } : {}),
    },
    deps.verify,
  );

  if (!verified.ok) {
    // Persist a fraud flag if the verification asked for one. No row, no payout.
    if (verified.flag) {
      await deps.apply.completion.flagFraud(
        verified.flag.attemptId,
        verified.flag.kind,
      );
    }
    // P2 — close the token oracle. `unknown_token` and `bad_signature` are both
    // auth-shaped (401) and MUST be indistinguishable in the response body, or a
    // caller can probe which tokens exist by watching the reason change. Collapse
    // both to a single opaque `unauthorized` reason. (Internal logging, if added,
    // may keep `verified.reason` to tell them apart — just not the wire body.)
    if (
      verified.reason === "bad_signature" ||
      verified.reason === "unknown_token"
    ) {
      return { status: 401, body: { ok: false, reason: "unauthorized" } };
    }
    if (verified.reason === "malformed_body") {
      return { status: 400, body: { ok: false, reason: verified.reason } };
    }
    return { status: 422, body: { ok: false, reason: verified.reason } };
  }

  // Build #7: pay THIS study's base + effort-bonus. The per-study amounts flow
  // through verify (`normalized.basePaise/bonusPaise`); the env amounts are only
  // a fallback for fakes/tests that omit study economics. The bonus auto-releases
  // on a clean + quality-ok completion (scales to many completions — no operator
  // in the clean path); a borderline one is withheld to the operator queue.
  const basePaise = verified.normalized.basePaise ?? deps.amountPaise;
  const bonusPaise = verified.normalized.bonusPaise ?? deps.bonusPaise ?? 0n;
  const result = await applyCompletion(
    {
      normalized: verified.normalized,
      basePaise,
      bonusPaise,
      bonusAutoRelease: shouldAutoReleaseBonus(verified.normalized),
      accounts: deps.accounts,
    },
    deps.apply,
  );

  // A concurrent duplicate beat the read-before-write guard and lost the unique
  // race in the DB (P0-2). The money transaction rolled back: no row, no payout.
  // Surface it like the verify-time duplicate (422), opaque and payout-free.
  if (result.duplicate) {
    return { status: 422, body: { ok: false, reason: "duplicate_completion" } };
  }

  // BEST-EFFORT, POST-COMMIT respondent-quality emission (#46). The money txn has
  // committed and the payout exists; this can NEVER change that. Wrapped in
  // try/catch so a quality-store failure is logged and SWALLOWED — it must never
  // fail the HTTP response or block the payout (mirrors the post-commit enqueue).
  // A replay is safe: `appendObservationIfNew` makes the emission a no-op, and the
  // pure-fold recompute never double-counts.
  if (deps.quality) {
    try {
      await recordCompletionQualitySignals(
        {
          participantId: verified.normalized.participantId,
          studyId: verified.normalized.studyId,
          attemptId: verified.normalized.attemptId,
          completionId: result.completionId,
          durationS: verified.normalized.durationS,
        },
        { ...deps.quality, now: deps.now ?? (() => new Date()) },
      );
    } catch (err) {
      // Best-effort: log + swallow. The participant is paid regardless (#46).
      console.error(
        "[complete] quality emission failed (payout unaffected):",
        err,
      );
    }
  }

  return {
    status: 200,
    body: {
      ok: true,
      completionId: result.completionId,
      payoutId: result.payout.id,
      payoutState: result.payout.state,
      payoutCreated: result.payoutCreated,
      // Build #7: the effort-bonus leg (null when the study has no bonus). State
      // is `created` when auto-released, `held` when withheld for review.
      bonusPayoutId: result.bonusPayout?.id ?? null,
      bonusState: result.bonusPayout?.state ?? null,
      bonusReleased: result.bonusReleased,
    },
  };
}
