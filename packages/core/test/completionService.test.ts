import { describe, expect, it } from "vitest";
import { applyCompletion, type NormalizedCompletion } from "../src/index.js";
import { createFakeApplyDeps } from "./fakes.js";

const ACCOUNTS = { cost: "acct_cost", payout: "acct_payout" };

function normalized(token: string): NormalizedCompletion {
  return {
    attemptId: "attempt_1",
    participantId: "participant_1",
    studyId: "study_1",
    token,
    arm: null,
    durationS: 45,
    attentionPass: true,
    payloadChecksum: "sum",
    rawPayload: { choice: "split" },
    deviceFingerprint: "fp_abc",
    borderline: false,
  };
}

describe("completionService.applyCompletion", () => {
  it("writes completion, marks attempt, posts a balanced cost txn, enqueues one payout", async () => {
    const { deps, completionState, ledgerState, queue } = createFakeApplyDeps();

    const res = await applyCompletion(
      { normalized: normalized("tok_1"), amountPaise: 5000n, accounts: ACCOUNTS },
      deps,
    );

    expect(res.duplicate).toBe(false);
    expect(completionState.completions).toHaveLength(1);
    expect(completionState.completedAttempts).toEqual(["attempt_1"]);
    // Dedup columns are denormalized onto the completion row (P0-2).
    expect(completionState.completions[0]?.participantId).toBe("participant_1");
    expect(completionState.completions[0]?.studyId).toBe("study_1");
    expect(completionState.completions[0]?.deviceFingerprint).toBe("fp_abc");

    // Cost txn ref is the token; legs balance.
    expect(ledgerState.txns).toHaveLength(1);
    expect(ledgerState.txns[0]?.ref).toBe("tok_1");
    expect(ledgerState.balances.get("acct_cost")).toBe(5000n);
    expect(ledgerState.balances.get("acct_payout")).toBe(-5000n);

    // Exactly one payout + one queued job.
    expect(completionState.payoutsByKey.size).toBe(1);
    if (!res.duplicate) expect(res.payoutCreated).toBe(true);
    expect(queue.jobsNamed("payout.process")).toHaveLength(1);
  });

  it("is idempotent: same token twice yields exactly one payout and one job", async () => {
    const { deps, completionState, queue } = createFakeApplyDeps();

    const first = await applyCompletion(
      { normalized: normalized("tok_dup"), amountPaise: 5000n, accounts: ACCOUNTS },
      deps,
    );
    const second = await applyCompletion(
      { normalized: normalized("tok_dup"), amountPaise: 5000n, accounts: ACCOUNTS },
      deps,
    );

    if (first.duplicate || second.duplicate) {
      throw new Error("neither call should report a duplicate here");
    }
    expect(first.payoutCreated).toBe(true);
    expect(second.payoutCreated).toBe(false);
    expect(first.payout.id).toBe(second.payout.id);
    expect(completionState.payoutsByKey.size).toBe(1);
    // The replay does not re-queue a second payout job.
    expect(queue.jobsNamed("payout.process")).toHaveLength(1);
  });

  // P0-1: a throw mid-transaction (here the payout insert) must roll back the
  // ENTIRE money mutation — no completion row, no attempt-status change, no
  // ledger txn, and no payout — and must NOT enqueue any job.
  it("rolls back fully if the payout insert throws mid-transaction", async () => {
    const { deps, completionState, ledgerState, queue } = createFakeApplyDeps({
      throwOnPayoutInsert: true,
    });

    await expect(
      applyCompletion(
        { normalized: normalized("tok_x"), amountPaise: 5000n, accounts: ACCOUNTS },
        deps,
      ),
    ).rejects.toThrow(/payout insert failure/);

    // Full rollback: nothing persisted.
    expect(completionState.completions).toHaveLength(0);
    expect(completionState.completedAttempts).toHaveLength(0);
    expect(completionState.payoutsByKey.size).toBe(0);
    expect(ledgerState.txns).toHaveLength(0);
    expect(ledgerState.entries).toHaveLength(0);
    expect(ledgerState.balances.get("acct_cost") ?? 0n).toBe(0n);
    expect(ledgerState.balances.get("acct_payout") ?? 0n).toBe(0n);
    // No queue work for a rolled-back mutation.
    expect(queue.jobs).toHaveLength(0);
  });

  // P0-2: a concurrent duplicate that beats the read-before-write guard hits the
  // DB UNIQUE(participant_id, study_id) constraint. The transaction rolls back
  // and we return a clean `duplicate` outcome with NO payout.
  it("returns duplicate (no payout) when the unique constraint is violated", async () => {
    const { deps, completionState, ledgerState, queue } = createFakeApplyDeps({
      duplicateParticipantStudy: new Set(["participant_1:study_1"]),
    });

    const res = await applyCompletion(
      { normalized: normalized("tok_dup2"), amountPaise: 5000n, accounts: ACCOUNTS },
      deps,
    );

    expect(res.duplicate).toBe(true);
    expect(completionState.completions).toHaveLength(0);
    expect(completionState.payoutsByKey.size).toBe(0);
    expect(ledgerState.txns).toHaveLength(0);
    expect(queue.jobs).toHaveLength(0);
  });

  // P0-2: simulate the concurrent race — first request wins, the second (same
  // participant+study, different token) hits the unique violation — and assert
  // exactly ONE payout survives across the two requests.
  it("a concurrent duplicate yields exactly one payout", async () => {
    const { deps, completionState, queue } = createFakeApplyDeps();

    const first = await applyCompletion(
      { normalized: normalized("tok_a"), amountPaise: 5000n, accounts: ACCOUNTS },
      deps,
    );
    expect(first.duplicate).toBe(false);

    // The second arrives with a DIFFERENT token (different attempt) but the same
    // participant+study, so it cannot dedup on the idempotency key — only the
    // unique(participant,study) constraint stops it.
    const taken = createFakeApplyDeps({
      duplicateParticipantStudy: new Set(["participant_1:study_1"]),
    });
    const second = await applyCompletion(
      { normalized: normalized("tok_b"), amountPaise: 5000n, accounts: ACCOUNTS },
      taken.deps,
    );

    expect(second.duplicate).toBe(true);
    // Exactly one payout / one job for this pair; the loser created neither.
    expect(completionState.payoutsByKey.size).toBe(1);
    expect(taken.completionState.payoutsByKey.size).toBe(0);
    expect(queue.jobsNamed("payout.process")).toHaveLength(1);
    expect(taken.queue.jobs).toHaveLength(0);
  });
});

// Build #7 — the base/bonus split at completion time.
describe("completionService — effort-bonus split (build #7)", () => {
  it("AUTO-RELEASES the bonus on a clean completion: two cost legs, two created payouts, two jobs", async () => {
    const { deps, completionState, ledgerState, queue } = createFakeApplyDeps();

    const res = await applyCompletion(
      {
        normalized: normalized("tok_clean"),
        basePaise: 5000n,
        bonusPaise: 2000n,
        bonusAutoRelease: true,
        accounts: ACCOUNTS,
      },
      deps,
    );

    if (res.duplicate) throw new Error("unexpected duplicate");
    // Base + bonus payouts both created, both `created` (no operator needed).
    expect(res.payout.state).toBe("created");
    expect(res.payout.leg).toBe("base");
    expect(res.bonusReleased).toBe(true);
    expect(res.bonusPayout?.state).toBe("created");
    expect(res.bonusPayout?.leg).toBe("bonus");
    expect(completionState.payoutsByKey.size).toBe(2);

    // Two cost txns (base + bonus) — both balanced. Liability = base + bonus.
    expect(ledgerState.txns.map((t) => t.kind)).toEqual([
      "completion_cost",
      "bonus_cost",
    ]);
    expect(ledgerState.balances.get("acct_cost")).toBe(7000n);
    expect(ledgerState.balances.get("acct_payout")).toBe(-7000n);

    // Both legs enqueued for settlement — scales without an operator.
    expect(queue.jobsNamed("payout.process")).toHaveLength(2);
  });

  it("WITHHOLDS the bonus on a flagged completion: base pays, bonus is HELD with NO ledger backing, no bonus job", async () => {
    const { deps, completionState, ledgerState, queue } = createFakeApplyDeps();

    const res = await applyCompletion(
      {
        normalized: normalized("tok_flagged"),
        basePaise: 5000n,
        bonusPaise: 2000n,
        bonusAutoRelease: false, // borderline → withhold
        accounts: ACCOUNTS,
      },
      deps,
    );

    if (res.duplicate) throw new Error("unexpected duplicate");
    // Base auto-pays as today.
    expect(res.payout.state).toBe("created");
    expect(res.bonusReleased).toBe(false);
    // The bonus exists but is HELD — awaiting an operator.
    expect(res.bonusPayout?.state).toBe("held");
    expect(res.bonusPayout?.leg).toBe("bonus");
    expect(completionState.payoutsByKey.size).toBe(2);

    // ONLY the base cost txn posted — a held bonus recognizes NO liability (A4).
    expect(ledgerState.txns.map((t) => t.kind)).toEqual(["completion_cost"]);
    expect(ledgerState.balances.get("acct_cost")).toBe(5000n);
    expect(ledgerState.balances.get("acct_payout")).toBe(-5000n);

    // Only the BASE leg is enqueued; a held bonus is never sent to the provider.
    expect(queue.jobsNamed("payout.process")).toHaveLength(1);
  });

  it("no bonus leg when the study has no bonus (bonusPaise = 0)", async () => {
    const { deps, completionState, ledgerState } = createFakeApplyDeps();

    const res = await applyCompletion(
      {
        normalized: normalized("tok_nobonus"),
        basePaise: 5000n,
        bonusPaise: 0n,
        bonusAutoRelease: true,
        accounts: ACCOUNTS,
      },
      deps,
    );

    if (res.duplicate) throw new Error("unexpected duplicate");
    expect(res.bonusPayout).toBeNull();
    expect(completionState.payoutsByKey.size).toBe(1);
    expect(ledgerState.txns).toHaveLength(1);
  });

  it("the legacy single `amountPaise` alias still maps to the base leg", async () => {
    const { deps, ledgerState } = createFakeApplyDeps();
    const res = await applyCompletion(
      { normalized: normalized("tok_legacy"), amountPaise: 5000n, accounts: ACCOUNTS },
      deps,
    );
    if (res.duplicate) throw new Error("unexpected duplicate");
    expect(res.payout.amountPaise).toBe(5000n);
    expect(res.bonusPayout).toBeNull();
    expect(ledgerState.balances.get("acct_payout")).toBe(-5000n);
  });
});
