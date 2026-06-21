import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  InMemoryQueue,
  type BonusOperatorDeps,
  type BonusReviewStore,
  type PayoutLeg,
  type PayoutRecord,
  type PayoutState,
  type PayoutStore,
  type PayoutTx,
  type RecordBonusReviewInput,
} from "@senu/core";
import {
  bonusActionSchema,
  handleApproveBonus,
  handleReflag,
} from "./handler.js";

const ACCOUNTS = { cost: "acct_cost", payout: "acct_payout" };
const COMPLETION = "11111111-1111-1111-1111-111111111111";

// --- minimal in-memory PayoutStore fake (no DB) ---------------------------
// Mirrors the real store's transition guarantee: ledger + row writes stage and
// commit only on success. Just enough for the bonus handlers.
function fakePayoutStore(
  seed: { id: string; state: PayoutState; leg: PayoutLeg; idempotencyKey: string }[],
): { store: PayoutStore; payouts: Map<string, PayoutRecord>; cash: () => bigint } {
  const payouts = new Map<string, PayoutRecord>();
  for (const s of seed) {
    payouts.set(s.id, {
      id: s.id,
      completionId: COMPLETION,
      participantId: "part_1",
      amountPaise: 2000n,
      state: s.state,
      leg: s.leg,
      utr: null,
      idempotencyKey: s.idempotencyKey,
      providerRef: null,
    });
  }
  const balances = new Map<string, bigint>();
  const store = {
    async getById(id: string) {
      const p = payouts.get(id);
      return p ? { ...p } : null;
    },
    async getByProviderRef() {
      return null;
    },
    async getBonusByCompletion(completionId: string) {
      for (const p of payouts.values()) {
        if (p.completionId === completionId && p.leg === "bonus") return { ...p };
      }
      return null;
    },
    async markProcessing() {
      return false;
    },
    async transition<T>(id: string, fn: (c: PayoutRecord, tx: PayoutTx) => Promise<T>): Promise<T> {
      const current = payouts.get(id)!;
      let stagedRow = { ...current };
      const staged = new Map(balances);
      const tx: PayoutTx = {
        async setState(pid, state, utr) {
          if (pid === stagedRow.id) stagedRow = { ...stagedRow, state, utr };
        },
        async insertTxn() {
          return { id: "txn" };
        },
        async insertEntries() {},
        async bumpBalance(acct, delta) {
          staged.set(acct, (staged.get(acct) ?? 0n) + delta);
        },
        async getBalance(acct) {
          return staged.get(acct) ?? 0n;
        },
      };
      const res = await fn({ ...current }, tx);
      balances.clear();
      for (const [k, v] of staged) balances.set(k, v);
      payouts.set(stagedRow.id, stagedRow);
      return res;
    },
    async listCreatedWithoutProviderRef() {
      return [];
    },
    async listProcessing() {
      return [];
    },
  } satisfies PayoutStore;
  return { store, payouts, cash: () => balances.get("acct_cash") ?? 0n };
}

function fakeReviews(): { store: BonusReviewStore; reviews: RecordBonusReviewInput[] } {
  const reviews: RecordBonusReviewInput[] = [];
  return {
    reviews,
    store: {
      async recordReview(i) {
        reviews.push(i);
      },
      async flagForReview() {},
    },
  };
}

function deps(store: PayoutStore, reviews: BonusReviewStore): BonusOperatorDeps {
  return { payouts: store, reviews, queue: new InMemoryQueue(), accounts: ACCOUNTS };
}

describe("bonus operator handlers (build #7)", () => {
  it("rejects a non-UUID completionId with 400", async () => {
    const { store } = fakePayoutStore([]);
    const { store: rv } = fakeReviews();
    const res = await handleApproveBonus({ completionId: "nope" }, "ops", deps(store, rv));
    expect(res.status).toBe(400);
    expect(res.body.ok).toBe(false);
  });

  it("approve: releases a held bonus (200, released, NOT green) and records audit", async () => {
    const { store } = fakePayoutStore([
      { id: "b1", state: "held", leg: "bonus", idempotencyKey: "tok:bonus" },
    ]);
    const { store: rv, reviews } = fakeReviews();
    const res = await handleApproveBonus({ completionId: COMPLETION }, "ops", deps(store, rv));
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.released).toBe(true);
    // Released → `created`, NOT `paid`: the API never claims green (§9).
    expect(res.body.bonusState).toBe("created");
    expect(reviews).toEqual([
      { completionId: COMPLETION, action: "approve_bonus", operator: "ops", note: null },
    ]);
  });

  it("approve is IDEMPOTENT: a second approve is 200 + released:false, never double-pays", async () => {
    const { store } = fakePayoutStore([
      { id: "b1", state: "held", leg: "bonus", idempotencyKey: "tok:bonus" },
    ]);
    const { store: rv, reviews } = fakeReviews();
    const d = deps(store, rv);
    await handleApproveBonus({ completionId: COMPLETION }, "ops", d);
    const second = await handleApproveBonus({ completionId: COMPLETION }, "ops", d);
    expect(second.status).toBe(200);
    expect(second.body.released).toBe(false);
    expect(second.body.reason).toBe("already_released");
    expect(reviews).toHaveLength(1); // only the first approve audited.
  });

  it("approve: 404 no_bonus when the completion has no bonus leg", async () => {
    const { store } = fakePayoutStore([
      { id: "p1", state: "created", leg: "base", idempotencyKey: "tok" },
    ]);
    const { store: rv } = fakeReviews();
    const res = await handleApproveBonus({ completionId: COMPLETION }, "ops", deps(store, rv));
    expect(res.status).toBe(404);
    expect(res.body.reason).toBe("no_bonus");
  });

  it("reflag: holds a created bonus (200, bonusHeld) and leaves the paid base alone", async () => {
    const { store, payouts } = fakePayoutStore([
      { id: "base1", state: "paid", leg: "base", idempotencyKey: "tok" },
      { id: "b1", state: "created", leg: "bonus", idempotencyKey: "tok:bonus" },
    ]);
    const { store: rv, reviews } = fakeReviews();
    const res = await handleReflag({ completionId: COMPLETION }, "ops", deps(store, rv));
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.bonusHeld).toBe(true);
    expect(payouts.get("b1")!.state).toBe("held");
    expect(payouts.get("base1")!.state).toBe("paid"); // no-clawback.
    expect(reviews[0]).toMatchObject({ action: "reflag" });
  });

  it("reflag: 200 already_in_flight when the bonus already settled (audited, no-clawback)", async () => {
    const { store, payouts } = fakePayoutStore([
      { id: "b1", state: "paid", leg: "bonus", idempotencyKey: "tok:bonus" },
    ]);
    const { store: rv, reviews } = fakeReviews();
    const res = await handleReflag({ completionId: COMPLETION }, "ops", deps(store, rv));
    expect(res.status).toBe(200);
    expect(res.body.bonusHeld).toBe(false);
    expect(res.body.reason).toBe("already_in_flight");
    expect(payouts.get("b1")!.state).toBe("paid"); // never unwound.
    expect(reviews).toHaveLength(1); // still audited.
  });

  it("the action schema requires a UUID and bounds the note", () => {
    expect(bonusActionSchema.safeParse({ completionId: COMPLETION }).success).toBe(true);
    expect(bonusActionSchema.safeParse({ completionId: "x" }).success).toBe(false);
    expect(
      bonusActionSchema.safeParse({ completionId: COMPLETION, note: "a".repeat(600) }).success,
    ).toBe(false);
  });
});

// The DoD requires the action APIs to be OPERATOR-GATED. Both routes must call
// `requireOperatorApi` and bail before touching the handler — assert structurally
// (the build #5 middleware is also default-deny for /api/operator/*).
describe("bonus action routes are operator-gated (build #5 gate)", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const route of ["approve/route.ts", "reflag/route.ts"]) {
    it(`${route} gates on requireOperatorApi before running the handler`, () => {
      const src = readFileSync(join(here, route), "utf8");
      expect(src).toContain("requireOperatorApi");
      const gateIdx = src.indexOf("requireOperatorApi");
      const handlerIdx = src.search(/handle(ApproveBonus|Reflag)/);
      // The auth call appears before the handler invocation.
      expect(gateIdx).toBeGreaterThanOrEqual(0);
      expect(gateIdx).toBeLessThan(handlerIdx);
      // And it short-circuits on failure.
      expect(src).toContain("if (!auth.ok) return auth.response");
    });
  }
});
