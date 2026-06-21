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
  };
}

describe("completionService.applyCompletion", () => {
  it("writes completion, marks attempt, posts a balanced cost txn, enqueues one payout", async () => {
    const { deps, completionState, ledgerState, queue } = createFakeApplyDeps();

    const res = await applyCompletion(
      { normalized: normalized("tok_1"), amountPaise: 5000n, accounts: ACCOUNTS },
      deps,
    );

    expect(completionState.completions).toHaveLength(1);
    expect(completionState.completedAttempts).toEqual(["attempt_1"]);

    // Cost txn ref is the token; legs balance.
    expect(ledgerState.txns).toHaveLength(1);
    expect(ledgerState.txns[0]?.ref).toBe("tok_1");
    expect(ledgerState.balances.get("acct_cost")).toBe(5000n);
    expect(ledgerState.balances.get("acct_payout")).toBe(-5000n);

    // Exactly one payout + one queued job.
    expect(completionState.payoutsByKey.size).toBe(1);
    expect(res.payoutCreated).toBe(true);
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

    expect(first.payoutCreated).toBe(true);
    expect(second.payoutCreated).toBe(false);
    expect(first.payout.id).toBe(second.payout.id);
    expect(completionState.payoutsByKey.size).toBe(1);
    // The replay does not re-queue a second payout job.
    expect(queue.jobsNamed("payout.process")).toHaveLength(1);
  });
});
