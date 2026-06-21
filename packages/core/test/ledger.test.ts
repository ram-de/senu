import { describe, expect, it } from "vitest";
import {
  LedgerImbalanceError,
  LedgerValidationError,
  balanceOf,
  post,
} from "../src/ledger.js";
import { createFakeLedgerStore } from "./fakes.js";

const CASH = "acct_cash";
const PAYOUT = "acct_payout";
const COST = "acct_cost";

describe("ledger.post", () => {
  it("posts a balanced txn and updates the balance cache", async () => {
    const { store, state } = createFakeLedgerStore();

    const posted = await post(store, {
      kind: "completion_cost",
      ref: "tok_1",
      legs: [
        { accountId: COST, direction: "debit", amountPaise: 5000n },
        { accountId: PAYOUT, direction: "credit", amountPaise: 5000n },
      ],
    });

    expect(posted.txnId).toBeTruthy();
    expect(state.txns).toHaveLength(1);
    expect(state.entries).toHaveLength(2);

    // debit raises, credit lowers (signed cache).
    expect(await balanceOf(store, COST)).toBe(5000n);
    expect(await balanceOf(store, PAYOUT)).toBe(-5000n);
  });

  it("throws LedgerImbalanceError when Σdebits !== Σcredits", async () => {
    const { store } = createFakeLedgerStore();
    await expect(
      post(store, {
        kind: "bad",
        ref: null,
        legs: [
          { accountId: COST, direction: "debit", amountPaise: 5000n },
          { accountId: PAYOUT, direction: "credit", amountPaise: 4999n },
        ],
      }),
    ).rejects.toBeInstanceOf(LedgerImbalanceError);
  });

  it("balance cache matches the journal across many posts", async () => {
    const { store, state } = createFakeLedgerStore();
    for (let i = 0; i < 10; i++) {
      await post(store, {
        kind: "completion_cost",
        ref: `tok_${i}`,
        legs: [
          { accountId: CASH, direction: "credit", amountPaise: 100n },
          { accountId: PAYOUT, direction: "debit", amountPaise: 100n },
        ],
      });
    }
    // Independently recompute from the journal and compare to the cache.
    const recomputed = new Map<string, bigint>();
    for (const e of state.entries) {
      const delta = e.direction === "debit" ? e.amountPaise : -e.amountPaise;
      recomputed.set(e.accountId, (recomputed.get(e.accountId) ?? 0n) + delta);
    }
    expect(await balanceOf(store, CASH)).toBe(recomputed.get(CASH));
    expect(await balanceOf(store, PAYOUT)).toBe(recomputed.get(PAYOUT));
    expect(await balanceOf(store, CASH)).toBe(-1000n);
    expect(await balanceOf(store, PAYOUT)).toBe(1000n);
  });

  it("a payout txn does not co-mingle the cost book", async () => {
    const { store } = createFakeLedgerStore();
    // Cost recognition.
    await post(store, {
      kind: "completion_cost",
      ref: "tok_1",
      legs: [
        { accountId: COST, direction: "debit", amountPaise: 5000n },
        { accountId: PAYOUT, direction: "credit", amountPaise: 5000n },
      ],
    });
    // Settlement: pay the participant from cash, clearing the payout liability.
    await post(store, {
      kind: "payout_settle",
      ref: "tok_1",
      legs: [
        { accountId: PAYOUT, direction: "debit", amountPaise: 5000n },
        { accountId: CASH, direction: "credit", amountPaise: 5000n },
      ],
    });
    // The cost book is untouched by settlement.
    expect(await balanceOf(store, COST)).toBe(5000n);
    expect(await balanceOf(store, PAYOUT)).toBe(0n);
    expect(await balanceOf(store, CASH)).toBe(-5000n);
  });

  it("rejects single-leg and non-positive legs", async () => {
    const { store } = createFakeLedgerStore();
    await expect(
      post(store, {
        kind: "bad",
        ref: null,
        legs: [{ accountId: COST, direction: "debit", amountPaise: 100n }],
      }),
    ).rejects.toBeInstanceOf(LedgerValidationError);
    await expect(
      post(store, {
        kind: "bad",
        ref: null,
        legs: [
          { accountId: COST, direction: "debit", amountPaise: 0n },
          { accountId: PAYOUT, direction: "credit", amountPaise: 0n },
        ],
      }),
    ).rejects.toBeInstanceOf(LedgerValidationError);
  });
});
