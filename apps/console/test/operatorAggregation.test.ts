import { describe, expect, it } from "vitest";
import {
  createFakeOperatorRepo,
  emptyState,
  type FakeState,
} from "./fakeOperatorRepo.js";

/**
 * Aggregation contract the console pages depend on (build #5). The fake repo
 * mirrors operatorRepo.ts's SQL arithmetic; these tests pin the numbers the
 * study-stats, payouts, completions, fraud, and money pages render.
 */

function seed(): FakeState {
  const s = emptyState();
  const now = new Date("2026-06-21T09:00:00Z");
  s.studies.push({
    id: "study_1",
    name: "Split the Loot",
    title: "Split the Loot",
    mode: "experiment",
    taskUrl: "https://decisionlab.click/split-the-loot",
    pricePaise: 5000n,
    bonusPaise: 0n,
    behaviorSchemaId: "split_the_loot.v1",
    armField: "arm",
    armValues: ["A", "B"],
    minTimeS: 60,
    targetCompletions: null,
    hmacSecretRef: "SPLIT_THE_LOOT_HMAC",
    lockedAt: null,
    createdAt: now,
  });
  // 3 completions: one paid, one processing, one failed.
  for (const [i, st] of (["paid", "processing", "failed"] as const).entries()) {
    const cid = `c_${i}`;
    s.completions.push({
      id: cid,
      studyId: "study_1",
      token: `snu_tok_${i}`,
      arm: i % 2 ? "B" : "A",
      durationS: 280 + i,
      attentionPass: true,
      verifiedAt: new Date(now.getTime() + i * 1000),
    });
    s.payouts.push({
      id: `p_${i}`,
      completionId: cid,
      participantId: `participant_${i}`,
      amountPaise: 5000n,
      state: st,
      utr: st === "paid" ? `UTR-${i}` : null,
      providerRef: st === "paid" ? `pout_${i}` : null,
      createdAt: now,
      updatedAt: new Date(now.getTime() + i * 1000),
    });
  }
  // ledger balances (ink business money)
  s.accounts.push(
    { book: "cost", accountId: "a_cost", name: "Sidira study cost", amountPaise: 15000n },
    { book: "payout", accountId: "a_pay", name: "Participant payout liability", amountPaise: 10000n },
    { book: "cash", accountId: "a_cash", name: "RazorpayX cash / bank-out", amountPaise: -5000n },
  );
  // one fraud flag
  s.fraud.push({
    id: "f_1",
    attemptId: "att_2",
    attemptToken: "snu_tok_2",
    studyId: "study_1",
    kind: "device_dup",
    createdAt: now,
  });
  return s;
}

describe("study stats aggregation", () => {
  it("computes completions, payouts-by-state, cost, paid, outstanding", async () => {
    const repo = createFakeOperatorRepo(seed());
    const stats = await repo.getStudyStats("study_1");
    expect(stats.completions).toBe(3);
    expect(stats.totalCostPaise).toBe(15000n); // 3 × ₹50
    expect(stats.totalPaidPaise).toBe(5000n); // only the paid one
    // processing (5000) + failed (5000) = 10000 still owed
    expect(stats.outstandingLiabilityPaise).toBe(10000n);
    const states = Object.fromEntries(
      stats.payoutsByState.map((p) => [p.state, p.count]),
    );
    expect(states).toEqual({ paid: 1, processing: 1, failed: 1 });
  });

  it("uncapped study reports filled = completions, target null, full=false", async () => {
    const repo = createFakeOperatorRepo(seed());
    const stats = await repo.getStudyStats("study_1");
    expect(stats.targetCompletions).toBeNull();
    expect(stats.liveIssued).toBe(0);
    expect(stats.filled).toBe(3); // 3 completions, 0 live-issued
    expect(stats.full).toBe(false);
  });

  it("capped study: filled = completed + live-issued; full when filled >= target", async () => {
    const s = seed();
    // Cap the study at 4. 3 completions already; add a live-issued attempt → 4.
    s.studies[0]!.targetCompletions = 4;
    s.liveAttempts.push({ id: "att_live", studyId: "study_1" });
    const repo = createFakeOperatorRepo(s);
    const stats = await repo.getStudyStats("study_1");
    expect(stats.targetCompletions).toBe(4);
    expect(stats.completions).toBe(3);
    expect(stats.liveIssued).toBe(1);
    expect(stats.filled).toBe(4);
    expect(stats.full).toBe(true); // 4 >= 4

    // Lower the cap demand: target 5 with the same fill → not full yet.
    s.studies[0]!.targetCompletions = 5;
    const repo2 = createFakeOperatorRepo(s);
    const stats2 = await repo2.getStudyStats("study_1");
    expect(stats2.filled).toBe(4);
    expect(stats2.full).toBe(false); // 4 < 5
  });
});

describe("payouts table + filter", () => {
  it("lists all payouts newest-first and filters by state", async () => {
    const repo = createFakeOperatorRepo(seed());
    const all = await repo.listPayouts({ limit: 100 });
    expect(all).toHaveLength(3);
    expect(all[0]!.studyName).toBe("Split the Loot");

    const failed = await repo.listPayouts({ states: ["failed", "reversed"] });
    expect(failed).toHaveLength(1);
    expect(failed[0]!.state).toBe("failed");
    expect(failed[0]!.utr).toBeNull();
  });
});

describe("completions monitor", () => {
  it("joins payout state + amount onto each completion", async () => {
    const repo = createFakeOperatorRepo(seed());
    const rows = await repo.listRecentCompletions(10);
    expect(rows).toHaveLength(3);
    const paid = rows.find((r) => r.payoutState === "paid");
    expect(paid?.amountPaise).toBe(5000n);
    expect(paid?.attentionPass).toBe(true);
  });
});

describe("fraud queue", () => {
  it("lists fraud flags joined to attempt + study", async () => {
    const repo = createFakeOperatorRepo(seed());
    const flags = await repo.listFraudFlags(50);
    expect(flags).toHaveLength(1);
    expect(flags[0]!.kind).toBe("device_dup");
    expect(flags[0]!.studyName).toBe("Split the Loot");
    expect(flags[0]!.attemptToken).toBe("snu_tok_2");
  });
});

describe("money / ledger view", () => {
  it("sums ledger balances by book (ink business money) and per-study cost", async () => {
    const repo = createFakeOperatorRepo(seed());
    const money = await repo.getMoneyView();
    expect(money.byBook.cost).toBe(15000n);
    expect(money.byBook.payout).toBe(10000n);
    expect(money.byBook.cash).toBe(-5000n);
    expect(money.perStudy).toHaveLength(1);
    const s = money.perStudy[0]!;
    expect(s.completions).toBe(3);
    expect(s.totalCostPaise).toBe(15000n);
    expect(s.totalPaidPaise).toBe(5000n);
    expect(s.outstandingLiabilityPaise).toBe(10000n);
  });
});

describe("study lock (reversible operator close-to-new-participants)", () => {
  it("setStudyLocked(true) stamps lockedAt; setStudyLocked(false) clears it", async () => {
    const state = seed();
    const repo = createFakeOperatorRepo(state);

    // Seeded study starts OPEN.
    expect((await repo.getStudy("study_1"))?.lockedAt).toBeNull();

    // Lock → a timestamp is stamped; getStudy reflects it.
    const locked = await repo.setStudyLocked("study_1", true);
    expect(locked).not.toBeNull();
    expect(locked!.lockedAt).toBeInstanceOf(Date);
    expect((await repo.getStudy("study_1"))?.lockedAt).toBeInstanceOf(Date);

    // Unlock → back to null (reversible). Money/completion state untouched.
    const unlocked = await repo.setStudyLocked("study_1", false);
    expect(unlocked!.lockedAt).toBeNull();
    expect((await repo.getStudy("study_1"))?.lockedAt).toBeNull();
    expect(state.completions).toHaveLength(3);
    expect(state.payouts).toHaveLength(3);
  });

  it("setStudyLocked on an unknown study returns null", async () => {
    const repo = createFakeOperatorRepo(seed());
    expect(await repo.setStudyLocked("nope", true)).toBeNull();
  });
});
