import { z } from "zod";
import {
  approveBonus,
  reflagCompletion,
  type BonusOperatorDeps,
} from "@senu/core";

/**
 * Pure handlers for the two operator effort-bonus actions (build #7). They
 * MUTATE money/audit state, so the routes POST + operator-gate them
 * (`requireOperatorApi`, build #5 session). Kept free of Next.js types so they
 * are unit-testable with the in-memory PayoutStore fake.
 *
 *  - Approve bonus → releases a `held` bonus (settles via the state machine) and
 *    is idempotent (a double-approve never double-pays).
 *  - Re-flag      → holds the (unpaid) bonus + records a review; never claws back
 *    settled base money.
 */

export const bonusActionSchema = z.object({
  completionId: z.string().uuid("completionId must be a UUID"),
  note: z.string().trim().max(500).optional(),
});

export interface BonusHandlerResponse {
  status: number;
  body: Record<string, unknown>;
}

export async function handleApproveBonus(
  raw: unknown,
  operator: string,
  deps: BonusOperatorDeps,
): Promise<BonusHandlerResponse> {
  const parsed = bonusActionSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        ok: false,
        reason: "invalid",
        errors: parsed.error.issues.map((i) => i.message),
      },
    };
  }

  const result = await approveBonus(
    {
      completionId: parsed.data.completionId,
      operator,
      note: parsed.data.note ?? null,
    },
    deps,
  );

  if (!result.ok) {
    // `already_released` is not an error to the operator — the bonus is already
    // moving; report it 200 + idempotent so a double-click is harmless.
    if (result.reason === "already_released") {
      return {
        status: 200,
        body: { ok: true, released: false, reason: "already_released" },
      };
    }
    return { status: 404, body: { ok: false, reason: result.reason } };
  }

  return {
    status: 200,
    body: {
      ok: true,
      released: true,
      // The bonus is now `created` — NOT payout-green yet. It turns green only
      // when it actually settles (`paid` with a UTR, §9).
      bonusState: result.bonusPayout.state,
    },
  };
}

export async function handleReflag(
  raw: unknown,
  operator: string,
  deps: BonusOperatorDeps,
): Promise<BonusHandlerResponse> {
  const parsed = bonusActionSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        ok: false,
        reason: "invalid",
        errors: parsed.error.issues.map((i) => i.message),
      },
    };
  }

  const result = await reflagCompletion(
    {
      completionId: parsed.data.completionId,
      operator,
      note: parsed.data.note ?? null,
    },
    deps,
  );

  if (!result.ok) {
    // `already_in_flight` — the bonus already left for the provider; the review
    // is still recorded for audit (no-clawback boundary). 200 + honest reason.
    if (result.reason === "already_in_flight") {
      return {
        status: 200,
        body: {
          ok: true,
          bonusHeld: false,
          reason: "already_in_flight",
          state: result.state ?? null,
        },
      };
    }
    // `no_bonus` — base-only study; the review was still recorded.
    return {
      status: 200,
      body: { ok: true, bonusHeld: false, reason: "no_bonus" },
    };
  }

  return {
    status: 200,
    body: {
      ok: true,
      bonusHeld: true,
      reversedLiability: result.reversedLiability,
    },
  };
}
