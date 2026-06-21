import { describe, expect, it } from "vitest";
import {
  applyTerminalTransition,
  DevPayoutProvider,
  processPayout,
  reconcilePayouts,
  type ProcessPayoutDeps,
  type ReconcileDeps,
  type SettlementAccountIds,
} from "../src/index.js";
import { createFakePayoutStore } from "./payoutFakes.js";

const ACCOUNTS: SettlementAccountIds = { payout: "acct_payout", cash: "acct_cash" };
const AMOUNT = 5000n;

function processDeps(store: ProcessPayoutDeps["payouts"]): ProcessPayoutDeps {
  return {
    payouts: store,
    provider: new DevPayoutProvider(),
    async resolveFundAccountRef() {
      return "fa_test";
    },
  };
}

describe("processPayout — created → processing", () => {
  it("advances a created payout to processing and persists the provider ref", async () => {
    const { store, payouts } = createFakePayoutStore([
      { id: "po1", amountPaise: AMOUNT, idempotencyKey: "tok1" },
    ]);
    const deps = processDeps(store);

    const out = await processPayout("po1", deps);

    expect(out.status).toBe("processed");
    const row = payouts.get("po1")!;
    expect(row.state).toBe("processing");
    expect(row.providerRef).toMatch(/^pout_dev_/);
  });

  it("is a no-op (no provider call) for a payout already processing — never double-pays", async () => {
    const { store, payouts } = createFakePayoutStore([
      { id: "po1", amountPaise: AMOUNT, idempotencyKey: "tok1" },
    ]);
    const provider = new DevPayoutProvider();
    const deps: ProcessPayoutDeps = {
      payouts: store,
      provider,
      async resolveFundAccountRef() {
        return "fa";
      },
    };

    const first = await processPayout("po1", deps);
    const second = await processPayout("po1", deps);

    expect(first.status).toBe("processed");
    expect(second.status).toBe("noop");
    // EXACTLY one provider create call for the token across both runs (A6).
    expect(provider.createCalls("tok1")).toBe(1);
    expect(payouts.get("po1")!.state).toBe("processing");
  });

  it("no-ops on a missing payout", async () => {
    const { store } = createFakePayoutStore([]);
    const out = await processPayout("nope", processDeps(store));
    expect(out).toEqual({ status: "noop", reason: "not_found" });
  });

  it("no-ops on a terminal payout (paid)", async () => {
    const { store } = createFakePayoutStore([
      { id: "po1", amountPaise: AMOUNT, idempotencyKey: "tok1", state: "paid", providerRef: "x" },
    ]);
    const out = await processPayout("po1", processDeps(store));
    expect(out.status).toBe("noop");
  });
});

describe("applyTerminalTransition — settlement + reversal (A4)", () => {
  function seedProcessing(id = "po1", key = "tok1") {
    return createFakePayoutStore([
      {
        id,
        amountPaise: AMOUNT,
        idempotencyKey: key,
        state: "processing",
        providerRef: `pref_${id}`,
      },
    ]);
  }

  it("paid: posts settlement (debit payout liability, credit cash) and records UTR", async () => {
    const { store, payouts, ledger } = seedProcessing();

    const out = await applyTerminalTransition("po1", "paid", "UTR123", {
      payouts: store,
      accounts: ACCOUNTS,
    });

    expect(out.status).toBe("applied");
    const row = payouts.get("po1")!;
    expect(row.state).toBe("paid");
    expect(row.utr).toBe("UTR123");

    // Settlement: liability debited (+amount), cash credited (−amount).
    expect(ledger.txns).toHaveLength(1);
    expect(ledger.txns[0]!.kind).toBe("payout_settlement");
    expect(ledger.txns[0]!.ref).toBe("tok1");
    expect(ledger.balances.get("acct_payout")).toBe(AMOUNT);
    expect(ledger.balances.get("acct_cash")).toBe(-AMOUNT);
  });

  it("paid then cost: liability nets to ZERO across cost + settlement", async () => {
    const { store, ledger } = seedProcessing();
    // Simulate applyCompletion's earlier cost txn that CREDITED the liability.
    ledger.balances.set("acct_payout", -AMOUNT);

    await applyTerminalTransition("po1", "paid", "UTR9", {
      payouts: store,
      accounts: ACCOUNTS,
    });

    // cost credited −5000, settlement debited +5000 ⇒ liability flat.
    expect(ledger.balances.get("acct_payout")).toBe(0n);
  });

  it("failed: ledger NO-OP — money never left, liability stays OUTSTANDING (no phantom cash)", async () => {
    const { store, payouts, ledger } = seedProcessing("po2", "tok2");
    ledger.balances.set("acct_payout", -AMOUNT); // the cost-txn liability.

    const out = await applyTerminalTransition("po2", "failed", null, {
      payouts: store,
      accounts: ACCOUNTS,
    });

    expect(out.status).toBe("applied");
    expect(payouts.get("po2")!.state).toBe("failed");
    expect(payouts.get("po2")!.utr).toBeNull();
    // No settlement txn at all: the earned liability remains owed for retry, and
    // cash is UNTOUCHED — crediting it would book a phantom bank outflow.
    expect(ledger.txns).toHaveLength(0);
    expect(ledger.balances.get("acct_payout")).toBe(-AMOUNT);
    expect(ledger.balances.get("acct_cash") ?? 0n).toBe(0n);
  });

  it("reversed: ledger NO-OP — liability stays outstanding, cash untouched", async () => {
    const { store, payouts, ledger } = seedProcessing("po3", "tok3");
    ledger.balances.set("acct_payout", -AMOUNT);

    const out = await applyTerminalTransition("po3", "reversed", null, {
      payouts: store,
      accounts: ACCOUNTS,
    });

    expect(out.status).toBe("applied");
    expect(payouts.get("po3")!.state).toBe("reversed");
    expect(ledger.txns).toHaveLength(0);
    expect(ledger.balances.get("acct_payout")).toBe(-AMOUNT);
    expect(ledger.balances.get("acct_cash") ?? 0n).toBe(0n);
  });

  it("paid WITHOUT a UTR: no-op, no settlement — reconciler re-polls (codex P2)", async () => {
    const { store, payouts, ledger } = seedProcessing("po4", "tok4");
    ledger.balances.set("acct_payout", -AMOUNT);

    const out = await applyTerminalTransition("po4", "paid", null, {
      payouts: store,
      accounts: ACCOUNTS,
    });

    expect(out.status).toBe("noop");
    if (out.status === "noop") expect(out.reason).toBe("paid_without_utr");
    // Still processing, nothing settled — money isn't proven to have moved.
    expect(payouts.get("po4")!.state).toBe("processing");
    expect(ledger.txns).toHaveLength(0);
    expect(ledger.balances.get("acct_payout")).toBe(-AMOUNT);
  });

  it("every settlement txn is balanced (Σdebits == Σcredits)", async () => {
    const { store, ledger } = seedProcessing();
    await applyTerminalTransition("po1", "paid", "UTR1", { payouts: store, accounts: ACCOUNTS });
    // Sum across all balance entries touched by the settlement must be zero
    // (every leg has its contra), so net of the cache deltas is zero.
    let net = 0n;
    for (const v of ledger.balances.values()) net += v;
    expect(net).toBe(0n);
  });

  it("IDEMPOTENT replay: applying paid twice settles ONCE (no double settlement)", async () => {
    const { store, ledger } = seedProcessing();

    const first = await applyTerminalTransition("po1", "paid", "UTR1", { payouts: store, accounts: ACCOUNTS });
    const second = await applyTerminalTransition("po1", "paid", "UTR1", { payouts: store, accounts: ACCOUNTS });

    expect(first.status).toBe("applied");
    expect(second.status).toBe("noop");
    if (second.status === "noop") expect(second.reason).toBe("already_terminal");
    // Only ONE settlement txn posted.
    expect(ledger.txns).toHaveLength(1);
    expect(ledger.balances.get("acct_payout")).toBe(AMOUNT);
  });

  it("never advances BACKWARD: a stale failed event after paid is a no-op", async () => {
    const { store, payouts, ledger } = seedProcessing();
    await applyTerminalTransition("po1", "paid", "UTR1", { payouts: store, accounts: ACCOUNTS });

    const stale = await applyTerminalTransition("po1", "failed", null, { payouts: store, accounts: ACCOUNTS });

    expect(stale.status).toBe("noop");
    expect(payouts.get("po1")!.state).toBe("paid"); // unchanged.
    expect(ledger.txns).toHaveLength(1); // no second posting.
  });

  it("no-ops a terminal transition on a payout still in created (reconciler retries later)", async () => {
    const { store, payouts } = createFakePayoutStore([
      { id: "po1", amountPaise: AMOUNT, idempotencyKey: "tok1", state: "created" },
    ]);
    const out = await applyTerminalTransition("po1", "paid", "UTR1", { payouts: store, accounts: ACCOUNTS });
    expect(out.status).toBe("noop");
    if (out.status === "noop") expect(out.reason).toBe("not_processing");
    expect(payouts.get("po1")!.state).toBe("created");
  });
});

describe("reconcilePayouts — durable backbone (build #6)", () => {
  function reconcileDeps(
    store: ReconcileDeps["payouts"],
    provider: DevPayoutProvider,
  ): ReconcileDeps {
    return {
      payouts: store,
      provider,
      accounts: ACCOUNTS,
      async resolveFundAccountRef() {
        return "fa";
      },
    };
  }

  it("(a) sweeps created payouts with no provider ref and processes them", async () => {
    const { store, payouts } = createFakePayoutStore([
      { id: "po1", amountPaise: AMOUNT, idempotencyKey: "t1" },
      { id: "po2", amountPaise: AMOUNT, idempotencyKey: "t2" },
    ]);
    const provider = new DevPayoutProvider();

    const res = await reconcilePayouts(reconcileDeps(store, provider));

    expect(res.swept).toBe(2);
    expect(payouts.get("po1")!.state).toBe("processing");
    expect(payouts.get("po2")!.state).toBe("processing");
  });

  it("(b) polls processing payouts and applies the terminal state + settlement", async () => {
    const provider = new DevPayoutProvider();
    // Drive po1 to processing through the provider so the providerRef is real.
    const created = await provider.createPayout({
      idempotencyKey: "t1",
      amountPaise: AMOUNT,
      fundAccountRef: "fa",
    });
    const { store, payouts, ledger } = createFakePayoutStore([
      {
        id: "po1",
        amountPaise: AMOUNT,
        idempotencyKey: "t1",
        state: "processing",
        providerRef: created.providerRef,
      },
    ]);
    // Provider now reports paid.
    provider.markPaid(created.providerRef, "UTRRECON");

    const res = await reconcilePayouts(reconcileDeps(store, provider));

    expect(res.polled).toBe(1);
    expect(res.settled).toBe(1);
    expect(payouts.get("po1")!.state).toBe("paid");
    expect(payouts.get("po1")!.utr).toBe("UTRRECON");
    expect(ledger.balances.get("acct_payout")).toBe(AMOUNT);
  });

  it("is re-runnable: a second reconcile after settlement changes nothing", async () => {
    const provider = new DevPayoutProvider();
    const created = await provider.createPayout({ idempotencyKey: "t1", amountPaise: AMOUNT, fundAccountRef: "fa" });
    const { store, ledger } = createFakePayoutStore([
      { id: "po1", amountPaise: AMOUNT, idempotencyKey: "t1", state: "processing", providerRef: created.providerRef },
    ]);
    provider.markPaid(created.providerRef, "UTR1");

    await reconcilePayouts(reconcileDeps(store, provider));
    const second = await reconcilePayouts(reconcileDeps(store, provider));

    // Second run: payout is now terminal, nothing to poll/settle again.
    expect(second.settled).toBe(0);
    expect(ledger.txns).toHaveLength(1); // still exactly one settlement.
  });

  it("end-to-end: created → (sweep) processing → (poll, provider failed) failed leaves liability OUTSTANDING", async () => {
    const { store, payouts, ledger } = createFakePayoutStore([
      { id: "po1", amountPaise: AMOUNT, idempotencyKey: "t1" },
    ]);
    ledger.balances.set("acct_payout", -AMOUNT); // the cost-txn liability.
    const provider = new DevPayoutProvider();

    // First reconcile sweeps it to processing.
    const r1 = await reconcilePayouts(reconcileDeps(store, provider));
    expect(r1.swept).toBe(1);
    const providerRef = payouts.get("po1")!.providerRef!;

    // Provider reports the payout failed; the money never left, so the second
    // reconcile flips state to `failed` but posts NO ledger settlement — the
    // earned liability stays outstanding for retry/manual resolution.
    provider.markFailed(providerRef);
    const r2 = await reconcilePayouts(reconcileDeps(store, provider));

    expect(r2.failed).toBe(1);
    expect(payouts.get("po1")!.state).toBe("failed");
    expect(ledger.balances.get("acct_payout")).toBe(-AMOUNT); // still owed.
    expect(ledger.balances.get("acct_cash") ?? 0n).toBe(0n); // no phantom outflow.
  });
});
