import { describe, expect, it, vi } from "vitest";
import {
  DevPayoutProvider,
  RazorpayXPayoutProvider,
  mapRazorpayXStatus,
  selectPayoutProvider,
} from "../src/index.js";

describe("mapRazorpayXStatus", () => {
  it("maps processed → paid", () => {
    expect(mapRazorpayXStatus("processed")).toBe("paid");
  });
  it("maps reversed → reversed", () => {
    expect(mapRazorpayXStatus("reversed")).toBe("reversed");
  });
  it("maps cancelled/rejected/failed → failed", () => {
    expect(mapRazorpayXStatus("cancelled")).toBe("failed");
    expect(mapRazorpayXStatus("rejected")).toBe("failed");
    expect(mapRazorpayXStatus("failed")).toBe("failed");
  });
  it("maps in-flight statuses → processing", () => {
    for (const s of ["queued", "pending", "scheduled", "processing"]) {
      expect(mapRazorpayXStatus(s)).toBe("processing");
    }
  });
  it("maps an unknown status → processing (keeps it in-flight, never premature terminal)", () => {
    expect(mapRazorpayXStatus("something_new")).toBe("processing");
  });
});

describe("DevPayoutProvider — determinism", () => {
  it("createPayout starts in processing and is deterministic (no randomness)", async () => {
    const p = new DevPayoutProvider();
    const r = await p.createPayout({ idempotencyKey: "tok", amountPaise: 5000n, fundAccountRef: "fa" });
    expect(r.state).toBe("processing");
    expect(r.providerRef).toBe("pout_dev_1");
  });

  it("is idempotent on the key: same token ⇒ same providerRef, one logical payout", async () => {
    const p = new DevPayoutProvider();
    const a = await p.createPayout({ idempotencyKey: "tok", amountPaise: 5000n, fundAccountRef: "fa" });
    const b = await p.createPayout({ idempotencyKey: "tok", amountPaise: 5000n, fundAccountRef: "fa" });
    expect(a.providerRef).toBe(b.providerRef);
    expect(p.createCalls("tok")).toBe(2); // called twice, but one payout.
  });

  it("getPayout reflects the driven terminal state + utr", async () => {
    const p = new DevPayoutProvider();
    const r = await p.createPayout({ idempotencyKey: "tok", amountPaise: 5000n, fundAccountRef: "fa" });
    expect((await p.getPayout(r.providerRef)).state).toBe("processing");
    p.markPaid(r.providerRef, "UTRX");
    expect(await p.getPayout(r.providerRef)).toEqual({ state: "paid", utr: "UTRX" });
    p.markFailed(r.providerRef);
    expect((await p.getPayout(r.providerRef)).state).toBe("failed");
  });
});

describe("selectPayoutProvider — env selection + prod hard-fail", () => {
  it("defaults to the dev provider in non-prod", () => {
    const p = selectPayoutProvider({ NODE_ENV: "development" });
    expect(p).toBeInstanceOf(DevPayoutProvider);
  });

  it("HARD-FAILS in production when the dev seam would be used (no creds)", () => {
    expect(() => selectPayoutProvider({ NODE_ENV: "production" })).toThrow(
      /must be 'razorpayx' in production/,
    );
  });

  it("HARD-FAILS when provider=razorpayx but creds are missing", () => {
    expect(() =>
      selectPayoutProvider({ SENU_PAYOUT_PROVIDER: "razorpayx", RAZORPAYX_KEY_ID: "k" }),
    ).toThrow(/requires RAZORPAYX_KEY_ID, RAZORPAYX_KEY_SECRET, RAZORPAYX_ACCOUNT_NUMBER/);
  });

  it("builds the real RazorpayX provider when all creds are present", () => {
    const p = selectPayoutProvider({
      SENU_PAYOUT_PROVIDER: "razorpayx",
      RAZORPAYX_KEY_ID: "k",
      RAZORPAYX_KEY_SECRET: "s",
      RAZORPAYX_ACCOUNT_NUMBER: "123",
    });
    expect(p).toBeInstanceOf(RazorpayXPayoutProvider);
  });
});

describe("RazorpayXPayoutProvider — real client (injected fetch, no socket)", () => {
  it("sends the completion token as the X-Payout-Idempotency header (A6) and maps status", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ id: "pout_RZP_1", status: "processing" }), { status: 200 }),
    ) as unknown as typeof fetch;

    const p = new RazorpayXPayoutProvider({
      keyId: "rzp_key",
      keySecret: "rzp_secret",
      accountNumber: "ACC123",
      fetchImpl,
    });

    const r = await p.createPayout({
      idempotencyKey: "completion_token_xyz",
      amountPaise: 5000n,
      fundAccountRef: "fa_RZP",
    });

    expect(r).toEqual({ providerRef: "pout_RZP_1", state: "processing" });
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(init.headers["X-Payout-Idempotency"]).toBe("completion_token_xyz");
    expect(init.headers.Authorization).toMatch(/^Basic /);
    const body = JSON.parse(init.body);
    expect(body.fund_account_id).toBe("fa_RZP");
    expect(body.amount).toBe(5000); // integer paise.
    expect(body.account_number).toBe("ACC123");
  });

  it("getPayout maps the provider status + returns the UTR", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ status: "processed", utr: "UTR_RZP" }), { status: 200 }),
    ) as unknown as typeof fetch;
    const p = new RazorpayXPayoutProvider({
      keyId: "k",
      keySecret: "s",
      accountNumber: "a",
      fetchImpl,
    });
    expect(await p.getPayout("pout_RZP_1")).toEqual({ state: "paid", utr: "UTR_RZP" });
  });

  it("throws on a non-2xx create (never silently 'succeeds')", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response("rate limited", { status: 429 }),
    ) as unknown as typeof fetch;
    const p = new RazorpayXPayoutProvider({ keyId: "k", keySecret: "s", accountNumber: "a", fetchImpl });
    await expect(
      p.createPayout({ idempotencyKey: "t", amountPaise: 1n, fundAccountRef: "fa" }),
    ).rejects.toThrow(/RazorpayX createPayout failed \(429\)/);
  });
});
