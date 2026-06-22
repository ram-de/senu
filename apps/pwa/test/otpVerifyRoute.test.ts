import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Route test for POST /api/otp/verify (returning sign-in + admission resume,
 * issue #42). We mock the session/store seams + env so the test asserts the
 * ROUTE's branch contract on the returning participant's admission state:
 *
 *  - unknown phone → a `verified` session + `{ ok, returning: false }`.
 *  - returning fully-onboarded (admitted + UPI) → `participant` session +
 *    `{ ok, returning: true, status: "participant" }`.
 *  - returning waitlisted → `waitlisted` session + the waitlist position.
 *  - returning admitted-but-no-UPI → `admitted_pending_upi` session (resume UPI).
 *
 * `verifyOtp` itself is covered in @senu/core; here we stub it via the store so
 * the verify always succeeds and we exercise the admission-resume fork.
 */

// --- mocks ----------------------------------------------------------------

const setSessionCookie = vi.fn(async (_claims: unknown) => {});

vi.mock("../lib/session", () => ({
  setSessionCookie: (claims: unknown) => setSessionCookie(claims),
}));

vi.mock("../lib/env", () => ({
  otpSalt: () => "otp-salt",
  piiSalt: () => "pii-salt",
}));

// A phone-hash → existing-admission map the fake admission store reads. The route
// hashes the proven phone with the pii salt, so the test seeds the SAME hash.
interface ExistingAdmission {
  participantId: string;
  status: "admitted" | "waitlisted";
  hasUpi: boolean;
  waitlistPosition: number | null;
}
let admissionByPhoneHash: Map<string, ExistingAdmission>;

vi.mock("../lib/stores", () => ({
  otpStore: () => ({}),
  otpProvider: () => ({}),
  admissionStore: () => ({
    async getAdmissionByPhoneHash(phoneHash: string) {
      return admissionByPhoneHash.get(phoneHash) ?? null;
    },
  }),
}));

// Make verifyOtp always succeed; keep the real hashPii + normalizeIndianPhone so
// the route's real hashing path runs.
vi.mock("@senu/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@senu/core")>();
  return {
    ...actual,
    verifyOtp: vi.fn(async () => ({ ok: true })),
  };
});

import { hashPii, normalizeIndianPhone } from "@senu/core";
import { POST } from "../app/api/otp/verify/route.js";

const RAW_PHONE = "9876543210";
const PHONE_E164 = normalizeIndianPhone(RAW_PHONE)!;
const PHONE_HASH = hashPii(PHONE_E164, "pii-salt");

function req(body: unknown): Request {
  return new Request("http://x/api/otp/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  admissionByPhoneHash = new Map();
  vi.clearAllMocks();
});

describe("POST /api/otp/verify — returning sign-in + admission resume (#42)", () => {
  it("returning fully-onboarded phone → participant session", async () => {
    admissionByPhoneHash.set(PHONE_HASH, {
      participantId: "participant_42",
      status: "admitted",
      hasUpi: true,
      waitlistPosition: null,
    });
    const res = await POST(req({ phone: RAW_PHONE, code: "123456" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({
      ok: true,
      returning: true,
      status: "participant",
    });
    expect(setSessionCookie).toHaveBeenCalledWith({
      stage: "participant",
      phone: PHONE_E164,
      participantId: "participant_42",
    });
  });

  it("returning waitlisted phone → waitlisted session + position", async () => {
    admissionByPhoneHash.set(PHONE_HASH, {
      participantId: "participant_7",
      status: "waitlisted",
      hasUpi: false,
      waitlistPosition: 12,
    });
    const res = await POST(req({ phone: RAW_PHONE, code: "123456" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({
      ok: true,
      returning: true,
      status: "waitlisted",
      waitlistPosition: 12,
    });
    expect(setSessionCookie).toHaveBeenCalledWith({
      stage: "waitlisted",
      phone: PHONE_E164,
      participantId: "participant_7",
    });
  });

  it("returning admitted-but-no-UPI → admitted_pending_upi session (resume UPI)", async () => {
    admissionByPhoneHash.set(PHONE_HASH, {
      participantId: "participant_9",
      status: "admitted",
      hasUpi: false,
      waitlistPosition: null,
    });
    const res = await POST(req({ phone: RAW_PHONE, code: "123456" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({
      ok: true,
      returning: true,
      status: "admitted_pending_upi",
    });
    expect(setSessionCookie).toHaveBeenCalledWith({
      stage: "admitted_pending_upi",
      phone: PHONE_E164,
      participantId: "participant_9",
    });
  });

  it("unknown phone → verified session + returning:false", async () => {
    const res = await POST(req({ phone: RAW_PHONE, code: "123456" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ ok: true, returning: false });
    expect(setSessionCookie).toHaveBeenCalledWith({
      stage: "verified",
      phone: PHONE_E164,
    });
  });

  it("rejects a malformed phone before any session is set", async () => {
    const res = await POST(req({ phone: "12345", code: "123456" }));
    expect(res.status).toBe(400);
    expect(setSessionCookie).not.toHaveBeenCalled();
  });
});
