import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  applyTerminalTransition,
  handlePayoutWebhook,
  processPayout,
  reconcilePayouts,
  DevPayoutProvider,
  RAZORPAY_SIGNATURE_HEADER,
  type PayoutRecord,
  type PayoutStore,
  type PayoutTx,
  type PayoutWebhookDeps,
  type ReconcileDeps,
  type SettlementAccountIds,
} from "@senu/core";

/**
 * Console-boundary tests for the payout state-machine (build #4). These exercise
 * the SAME pure handlers the routes wire (`@senu/core` export surface) with an
 * inline in-memory PayoutStore — no DB, no network — so the console package's
 * dependency on the seam is verified end to end.
 */

const SECRET = "whsec_console";
const ACCOUNTS: SettlementAccountIds = { payout: "acct_payout", cash: "acct_cash" };
const AMOUNT = 5000n;

function inMemoryStore(seed: PayoutRecord[]): {
  store: PayoutStore;
  rows: Map<string, PayoutRecord>;
  ledgerTxns: { kind: string }[];
} {
  const rows = new Map(seed.map((p) => [p.id, { ...p }]));
  const ledgerTxns: { kind: string }[] = [];
  const balances = new Map<string, bigint>();
  const store: PayoutStore = {
    async getById(id) {
      const r = rows.get(id);
      return r ? { ...r } : null;
    },
    async getByProviderRef(ref) {
      for (const r of rows.values()) if (r.providerRef === ref) return { ...r };
      return null;
    },
    async getBonusByCompletion(completionId) {
      for (const r of rows.values()) {
        if (r.completionId === completionId && r.leg === "bonus") return { ...r };
      }
      return null;
    },
    async markProcessing(id, providerRef) {
      const r = rows.get(id);
      if (!r || r.state !== "created") return false;
      rows.set(id, { ...r, state: "processing", providerRef });
      return true;
    },
    async transition(id, fn) {
      const current = rows.get(id);
      let staged = current ? { ...current } : current;
      const tx: PayoutTx = {
        async setState(pid, state, utr) {
          if (staged && staged.id === pid) staged = { ...staged, state, utr };
        },
        async insertTxn(input) {
          ledgerTxns.push({ kind: input.kind });
          return { id: `t_${ledgerTxns.length}` };
        },
        async insertEntries() {},
        async bumpBalance(acct, delta) {
          balances.set(acct, (balances.get(acct) ?? 0n) + delta);
        },
        async getBalance(acct) {
          return balances.get(acct) ?? 0n;
        },
      };
      const out = await fn(
        current ? { ...current } : (undefined as unknown as PayoutRecord),
        tx,
      );
      if (staged) rows.set(staged.id, staged);
      return out;
    },
    async listCreatedWithoutProviderRef(limit) {
      return [...rows.values()]
        .filter((r) => r.state === "created" && !r.providerRef)
        .slice(0, limit)
        .map((r) => ({ ...r }));
    },
    async listProcessing(limit) {
      return [...rows.values()]
        .filter((r) => r.state === "processing")
        .slice(0, limit)
        .map((r) => ({ ...r }));
    },
  };
  return { store, rows, ledgerTxns };
}

function row(over: Partial<PayoutRecord> = {}): PayoutRecord {
  return {
    id: "po1",
    completionId: "c1",
    participantId: "part1",
    amountPaise: AMOUNT,
    state: "processing",
    leg: "base",
    utr: null,
    idempotencyKey: "tok1",
    providerRef: "pout_RZP_1",
    ...over,
  };
}

function sign(raw: string): string {
  return createHmac("sha256", SECRET).update(raw).digest("hex");
}

function body(event: string, utr?: string): string {
  return JSON.stringify({
    event,
    payload: { payout: { entity: { id: "pout_RZP_1", status: event, utr: utr ?? null } } },
  });
}

describe("console payout webhook boundary", () => {
  it("processed event settles a processing payout (paid + UTR)", async () => {
    const { store, rows } = inMemoryStore([row()]);
    const deps: PayoutWebhookDeps = { payouts: store, accounts: ACCOUNTS, webhookSecret: SECRET };
    const raw = body("payout.processed", "UTR_OK");

    const res = await handlePayoutWebhook({ rawBody: raw, signature: sign(raw) }, deps);

    expect(res.status).toBe(200);
    expect(rows.get("po1")!.state).toBe("paid");
    expect(rows.get("po1")!.utr).toBe("UTR_OK");
  });

  it("rejects a forged signature (401, no state change)", async () => {
    const { store, rows } = inMemoryStore([row()]);
    const deps: PayoutWebhookDeps = { payouts: store, accounts: ACCOUNTS, webhookSecret: SECRET };
    const raw = body("payout.processed", "UTR_OK");
    const res = await handlePayoutWebhook({ rawBody: raw, signature: "forged" }, deps);
    expect(res.status).toBe(401);
    expect(rows.get("po1")!.state).toBe("processing");
  });

  it("exposes the canonical razorpay signature header", () => {
    expect(RAZORPAY_SIGNATURE_HEADER).toBe("x-razorpay-signature");
  });
});

describe("console reconcile boundary", () => {
  it("sweeps created then a later poll settles via the provider", async () => {
    const { store, rows } = inMemoryStore([row({ state: "created", providerRef: null })]);
    const provider = new DevPayoutProvider();
    const deps: ReconcileDeps = {
      payouts: store,
      provider,
      accounts: ACCOUNTS,
      async resolveFundAccountRef() {
        return "fa";
      },
    };

    const r1 = await reconcilePayouts(deps);
    expect(r1.swept).toBe(1);
    expect(rows.get("po1")!.state).toBe("processing");

    provider.markPaid(rows.get("po1")!.providerRef!, "UTR_RECON");
    const r2 = await reconcilePayouts(deps);
    expect(r2.settled).toBe(1);
    expect(rows.get("po1")!.state).toBe("paid");
  });

  it("processPayout is a no-op on an already-processing payout (idempotent)", async () => {
    const { store } = inMemoryStore([row()]);
    const provider = new DevPayoutProvider();
    const out = await processPayout("po1", {
      payouts: store,
      provider,
      async resolveFundAccountRef() {
        return "fa";
      },
    });
    expect(out.status).toBe("noop");
    expect(provider.createCalls("tok1")).toBe(0);
  });

  it("applyTerminalTransition is replay-safe at the console boundary", async () => {
    const { store, ledgerTxns } = inMemoryStore([row()]);
    const deps = { payouts: store, accounts: ACCOUNTS };
    await applyTerminalTransition("po1", "paid", "UTR1", deps);
    const second = await applyTerminalTransition("po1", "paid", "UTR1", deps);
    expect(second.status).toBe("noop");
    expect(ledgerTxns).toHaveLength(1);
  });
});
