import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  handlePayoutWebhook,
  RAZORPAY_SIGNATURE_HEADER,
  type PayoutWebhookDeps,
  type SettlementAccountIds,
} from "../src/index.js";
import { createFakePayoutStore } from "./payoutFakes.js";

const SECRET = "whsec_test";
const ACCOUNTS: SettlementAccountIds = { payout: "acct_payout", cash: "acct_cash" };
const AMOUNT = 5000n;

function sign(rawBody: string): string {
  return createHmac("sha256", SECRET).update(rawBody).digest("hex");
}

function webhookBody(event: string, providerRef: string, utr?: string): string {
  return JSON.stringify({
    event,
    payload: { payout: { entity: { id: providerRef, status: event, utr: utr ?? null } } },
  });
}

function deps(store: PayoutWebhookDeps["payouts"]): PayoutWebhookDeps {
  return { payouts: store, accounts: ACCOUNTS, webhookSecret: SECRET };
}

function seedProcessing() {
  return createFakePayoutStore([
    {
      id: "po1",
      amountPaise: AMOUNT,
      idempotencyKey: "tok1",
      state: "processing",
      providerRef: "pout_RZP_1",
    },
  ]);
}

describe("handlePayoutWebhook — signature verification", () => {
  it("rejects a missing signature with 401 and changes nothing", async () => {
    const { store, payouts } = seedProcessing();
    const raw = webhookBody("payout.processed", "pout_RZP_1", "UTR1");
    const res = await handlePayoutWebhook({ rawBody: raw, signature: null }, deps(store));
    expect(res.status).toBe(401);
    expect(payouts.get("po1")!.state).toBe("processing");
  });

  it("rejects a bad signature with 401 and changes nothing", async () => {
    const { store, payouts, ledger } = seedProcessing();
    const raw = webhookBody("payout.processed", "pout_RZP_1", "UTR1");
    const res = await handlePayoutWebhook({ rawBody: raw, signature: "deadbeef" }, deps(store));
    expect(res.status).toBe(401);
    expect(payouts.get("po1")!.state).toBe("processing");
    expect(ledger.txns).toHaveLength(0);
  });

  it("a tampered body fails verification (HMAC over the raw bytes)", async () => {
    const { store, payouts } = seedProcessing();
    const raw = webhookBody("payout.processed", "pout_RZP_1", "UTR1");
    const sig = sign(raw);
    const tampered = raw.replace("UTR1", "UTR_HACKED");
    const res = await handlePayoutWebhook({ rawBody: tampered, signature: sig }, deps(store));
    expect(res.status).toBe(401);
    expect(payouts.get("po1")!.state).toBe("processing");
  });
});

describe("handlePayoutWebhook — event mapping + settlement", () => {
  it("payout.processed → paid, records UTR, posts settlement", async () => {
    const { store, payouts, ledger } = seedProcessing();
    const raw = webhookBody("payout.processed", "pout_RZP_1", "UTR_OK");
    const res = await handlePayoutWebhook({ rawBody: raw, signature: sign(raw) }, deps(store));

    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe("applied");
    expect(payouts.get("po1")!.state).toBe("paid");
    expect(payouts.get("po1")!.utr).toBe("UTR_OK");
    expect(ledger.balances.get("acct_payout")).toBe(AMOUNT);
    expect(ledger.balances.get("acct_cash")).toBe(-AMOUNT);
  });

  it("payout.failed → failed, leaves the liability outstanding (no phantom cash)", async () => {
    const { store, payouts, ledger } = seedProcessing();
    ledger.balances.set("acct_payout", -AMOUNT); // the cost-txn liability.
    const raw = webhookBody("payout.failed", "pout_RZP_1");
    const res = await handlePayoutWebhook({ rawBody: raw, signature: sign(raw) }, deps(store));

    expect(res.status).toBe(200);
    expect(payouts.get("po1")!.state).toBe("failed");
    // Money never left → ledger no-op: liability still owed, cash untouched.
    expect(ledger.balances.get("acct_payout")).toBe(-AMOUNT);
    expect(ledger.balances.get("acct_cash") ?? 0n).toBe(0n);
  });

  it("payout.reversed → reversed", async () => {
    const { store, payouts } = seedProcessing();
    const raw = webhookBody("payout.reversed", "pout_RZP_1");
    const res = await handlePayoutWebhook({ rawBody: raw, signature: sign(raw) }, deps(store));
    expect(res.status).toBe(200);
    expect(payouts.get("po1")!.state).toBe("reversed");
  });

  it("ACKs (200, ignored) an event we don't act on (e.g. payout.queued)", async () => {
    const { store, payouts } = seedProcessing();
    const raw = webhookBody("payout.queued", "pout_RZP_1");
    const res = await handlePayoutWebhook({ rawBody: raw, signature: sign(raw) }, deps(store));
    expect(res.status).toBe(200);
    expect(res.body.ignored).toBe(true);
    expect(payouts.get("po1")!.state).toBe("processing");
  });

  it("ACKs (200) an unknown provider payout without erroring", async () => {
    const { store } = seedProcessing();
    const raw = webhookBody("payout.processed", "pout_UNKNOWN", "UTR");
    const res = await handlePayoutWebhook({ rawBody: raw, signature: sign(raw) }, deps(store));
    expect(res.status).toBe(200);
    expect(res.body.unknown_payout).toBe(true);
  });
});

describe("handlePayoutWebhook — idempotency / no backward transition", () => {
  it("REPLAY-SAFE: the same processed event twice settles once", async () => {
    const { store, payouts, ledger } = seedProcessing();
    const raw = webhookBody("payout.processed", "pout_RZP_1", "UTR1");

    const first = await handlePayoutWebhook({ rawBody: raw, signature: sign(raw) }, deps(store));
    const second = await handlePayoutWebhook({ rawBody: raw, signature: sign(raw) }, deps(store));

    expect(first.body.outcome).toBe("applied");
    expect(second.body.outcome).toBe("noop");
    expect(payouts.get("po1")!.state).toBe("paid");
    expect(ledger.txns).toHaveLength(1); // ONE settlement only.
  });

  it("never advances backward: a failed event arriving AFTER paid is a no-op", async () => {
    const { store, payouts, ledger } = seedProcessing();
    const paid = webhookBody("payout.processed", "pout_RZP_1", "UTR1");
    await handlePayoutWebhook({ rawBody: paid, signature: sign(paid) }, deps(store));

    const failed = webhookBody("payout.failed", "pout_RZP_1");
    const res = await handlePayoutWebhook({ rawBody: failed, signature: sign(failed) }, deps(store));

    expect(res.body.outcome).toBe("noop");
    expect(payouts.get("po1")!.state).toBe("paid"); // unchanged.
    expect(ledger.txns).toHaveLength(1);
  });

  it("exposes the canonical signature header name", () => {
    expect(RAZORPAY_SIGNATURE_HEADER).toBe("x-razorpay-signature");
  });
});
