import { describe, expect, it } from "vitest";
import {
  approveBonus,
  reflagBonus,
  reflagCompletion,
  releaseBonus,
  InMemoryQueue,
  type BonusOperatorDeps,
  type BonusReviewStore,
  type CostAccountIds,
  type FraudKind,
  type RecordBonusReviewInput,
} from "../src/index.js";
import { createFakePayoutStore } from "./payoutFakes.js";

const ACCOUNTS: CostAccountIds = { cost: "acct_cost", payout: "acct_payout" };
const BONUS = 2000n;

function fakeReviews(): {
  store: BonusReviewStore;
  reviews: RecordBonusReviewInput[];
  flags: { completionId: string; kind: FraudKind }[];
} {
  const reviews: RecordBonusReviewInput[] = [];
  const flags: { completionId: string; kind: FraudKind }[] = [];
  return {
    reviews,
    flags,
    store: {
      async recordReview(input) {
        reviews.push(input);
      },
      async flagForReview(completionId, kind) {
        flags.push({ completionId, kind });
      },
    },
  };
}

// ---------------------------------------------------------------------------
// releaseBonus / reflagBonus — the money-state primitives
// ---------------------------------------------------------------------------

describe("releaseBonus — held → created + recognize liability (build #7)", () => {
  it("releases a held bonus: posts a balanced bonus_cost txn, NO cash leg", async () => {
    const { store, payouts, ledger } = createFakePayoutStore([
      {
        id: "b1",
        completionId: "c1",
        amountPaise: BONUS,
        idempotencyKey: "tok:bonus",
        leg: "bonus",
        state: "held",
      },
    ]);

    const out = await releaseBonus("b1", { payouts: store, accounts: ACCOUNTS });

    expect(out.status).toBe("released");
    expect(payouts.get("b1")!.state).toBe("created");
    // Bonus cost recognized: debit cost (+), credit payout liability (−). No cash.
    expect(ledger.txns).toHaveLength(1);
    expect(ledger.txns[0]!.kind).toBe("bonus_cost");
    expect(ledger.balances.get("acct_cost")).toBe(BONUS);
    expect(ledger.balances.get("acct_payout")).toBe(-BONUS);
    expect(ledger.balances.get("acct_cash") ?? 0n).toBe(0n);
  });

  it("is IDEMPOTENT: releasing twice recognizes the liability ONCE (no double-recognize)", async () => {
    const { store, ledger } = createFakePayoutStore([
      { id: "b1", amountPaise: BONUS, idempotencyKey: "k", leg: "bonus", state: "held" },
    ]);

    const first = await releaseBonus("b1", { payouts: store, accounts: ACCOUNTS });
    const second = await releaseBonus("b1", { payouts: store, accounts: ACCOUNTS });

    expect(first.status).toBe("released");
    expect(second.status).toBe("noop");
    if (second.status === "noop") expect(second.reason).toBe("already_released");
    expect(ledger.txns).toHaveLength(1); // recognized exactly once.
  });

  it("refuses to release a base leg", async () => {
    const { store } = createFakePayoutStore([
      { id: "p1", amountPaise: 5000n, idempotencyKey: "k", leg: "base", state: "held" },
    ]);
    const out = await releaseBonus("p1", { payouts: store, accounts: ACCOUNTS });
    expect(out.status).toBe("noop");
    if (out.status === "noop") expect(out.reason).toBe("not_bonus");
  });
});

describe("reflagBonus — hold the unpaid bonus, no-clawback (build #7)", () => {
  it("holds an auto-released (created) bonus and REVERSES the recognized liability", async () => {
    const { store, payouts, ledger } = createFakePayoutStore([
      { id: "b1", amountPaise: BONUS, idempotencyKey: "k", leg: "bonus", state: "created" },
    ]);
    // Simulate the cost txn that recognized the liability when it auto-released.
    ledger.balances.set("acct_cost", BONUS);
    ledger.balances.set("acct_payout", -BONUS);

    const out = await reflagBonus("b1", { payouts: store, accounts: ACCOUNTS });

    expect(out.status).toBe("held");
    if (out.status === "held") expect(out.reversedLiability).toBe(true);
    expect(payouts.get("b1")!.state).toBe("held");
    // Liability reversed back to zero — a held bonus carries no liability.
    expect(ledger.balances.get("acct_cost")).toBe(0n);
    expect(ledger.balances.get("acct_payout")).toBe(0n);
  });

  it("NO-CLAWBACK: a bonus already processing cannot be held (money left for the provider)", async () => {
    const { store, payouts, ledger } = createFakePayoutStore([
      {
        id: "b1",
        amountPaise: BONUS,
        idempotencyKey: "k",
        leg: "bonus",
        state: "processing",
        providerRef: "x",
      },
    ]);

    const out = await reflagBonus("b1", { payouts: store, accounts: ACCOUNTS });

    expect(out.status).toBe("noop");
    if (out.status === "noop") expect(out.reason).toBe("already_in_flight");
    expect(payouts.get("b1")!.state).toBe("processing"); // unchanged.
    expect(ledger.txns).toHaveLength(0); // nothing reversed.
  });

  it("NO-CLAWBACK: a PAID bonus is never unwound", async () => {
    const { store, payouts } = createFakePayoutStore([
      { id: "b1", amountPaise: BONUS, idempotencyKey: "k", leg: "bonus", state: "paid", utr: "U" },
    ]);
    const out = await reflagBonus("b1", { payouts: store, accounts: ACCOUNTS });
    expect(out.status).toBe("noop");
    expect(payouts.get("b1")!.state).toBe("paid");
  });

  it("an already-held bonus stays held (no ledger change)", async () => {
    const { store, ledger } = createFakePayoutStore([
      { id: "b1", amountPaise: BONUS, idempotencyKey: "k", leg: "bonus", state: "held" },
    ]);
    const out = await reflagBonus("b1", { payouts: store, accounts: ACCOUNTS });
    expect(out.status).toBe("held");
    if (out.status === "held") expect(out.reversedLiability).toBe(false);
    expect(ledger.txns).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// approveBonus / reflagCompletion — the operator orchestrations + audit
// ---------------------------------------------------------------------------

function operatorDeps(
  store: BonusOperatorDeps["payouts"],
  reviews: BonusReviewStore,
  queue: InMemoryQueue,
): BonusOperatorDeps {
  return { payouts: store, reviews, queue, accounts: ACCOUNTS };
}

describe("approveBonus (operator action) — release + audit + enqueue", () => {
  it("releases a held bonus, records an audit row, and enqueues it for settlement", async () => {
    const { store, payouts } = createFakePayoutStore([
      {
        id: "b1",
        completionId: "c1",
        amountPaise: BONUS,
        idempotencyKey: "tok:bonus",
        leg: "bonus",
        state: "held",
      },
    ]);
    const { store: reviewStore, reviews } = fakeReviews();
    const queue = new InMemoryQueue();

    const res = await approveBonus(
      { completionId: "c1", operator: "ops@senu" },
      operatorDeps(store, reviewStore, queue),
    );

    expect(res.ok).toBe(true);
    // The bonus is now `created` — NOT green; green only after it settles (§9).
    expect(payouts.get("b1")!.state).toBe("created");
    expect(reviews).toEqual([
      { completionId: "c1", action: "approve_bonus", operator: "ops@senu", note: null },
    ]);
    // Enqueued with the bonus leg's own idempotency key.
    const jobs = queue.jobsNamed("payout.process");
    expect(jobs).toHaveLength(1);
    expect((jobs[0]!.data as { idempotencyKey: string }).idempotencyKey).toBe(
      "tok:bonus",
    );
  });

  it("is IDEMPOTENT: a double-approve never double-pays and adds no second job/audit", async () => {
    const { store } = createFakePayoutStore([
      {
        id: "b1",
        completionId: "c1",
        amountPaise: BONUS,
        idempotencyKey: "tok:bonus",
        leg: "bonus",
        state: "held",
      },
    ]);
    const { store: reviewStore, reviews } = fakeReviews();
    const queue = new InMemoryQueue();
    const deps = operatorDeps(store, reviewStore, queue);

    const first = await approveBonus({ completionId: "c1", operator: "o" }, deps);
    const second = await approveBonus({ completionId: "c1", operator: "o" }, deps);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.reason).toBe("already_released");
    // Exactly ONE audit row + ONE settlement job across both approvals.
    expect(reviews).toHaveLength(1);
    expect(queue.jobsNamed("payout.process")).toHaveLength(1);
  });

  it("reports no_bonus for a completion with no bonus leg", async () => {
    const { store } = createFakePayoutStore([
      { id: "p1", completionId: "c1", amountPaise: 5000n, idempotencyKey: "k", leg: "base", state: "created" },
    ]);
    const { store: reviewStore } = fakeReviews();
    const res = await approveBonus(
      { completionId: "c1", operator: "o" },
      operatorDeps(store, reviewStore, new InMemoryQueue()),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("no_bonus");
  });
});

describe("reflagCompletion (operator action) — hold bonus + queue flag + audit", () => {
  it("holds a created bonus, records a reflag review + a fraud flag, never touches the base", async () => {
    const { store, payouts, ledger } = createFakePayoutStore([
      { id: "base1", completionId: "c1", amountPaise: 5000n, idempotencyKey: "tok", leg: "base", state: "paid", utr: "U" },
      { id: "b1", completionId: "c1", amountPaise: BONUS, idempotencyKey: "tok:bonus", leg: "bonus", state: "created" },
    ]);
    ledger.balances.set("acct_cost", BONUS);
    ledger.balances.set("acct_payout", -BONUS);
    const { store: reviewStore, reviews, flags } = fakeReviews();

    const res = await reflagCompletion(
      { completionId: "c1", operator: "ops", note: "looks scripted" },
      operatorDeps(store, reviewStore, new InMemoryQueue()),
    );

    expect(res.ok).toBe(true);
    if (res.ok) expect(res.bonusHeld).toBe(true);
    // Bonus held + liability reversed; the PAID base is untouched (no-clawback).
    expect(payouts.get("b1")!.state).toBe("held");
    expect(payouts.get("base1")!.state).toBe("paid");
    expect(ledger.balances.get("acct_payout")).toBe(0n);
    // Audit + queue flag both recorded.
    expect(reviews[0]).toMatchObject({ action: "reflag", operator: "ops" });
    expect(flags).toHaveLength(1);
  });

  it("records the review even when the bonus already settled (no-clawback, audited)", async () => {
    const { store, payouts } = createFakePayoutStore([
      { id: "b1", completionId: "c1", amountPaise: BONUS, idempotencyKey: "tok:bonus", leg: "bonus", state: "paid", utr: "U" },
    ]);
    const { store: reviewStore, reviews } = fakeReviews();

    const res = await reflagCompletion(
      { completionId: "c1", operator: "ops" },
      operatorDeps(store, reviewStore, new InMemoryQueue()),
    );

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("already_in_flight");
    expect(payouts.get("b1")!.state).toBe("paid"); // never unwound.
    expect(reviews).toHaveLength(1); // still audited.
  });
});
