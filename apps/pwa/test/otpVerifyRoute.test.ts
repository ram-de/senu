import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Route test for POST /api/otp/verify (PART A — returning sign-in). We mock the
 * session/store seams + env so the test asserts the ROUTE's branch contract:
 *
 *  - a returning phone (a participant exists for its hash) → a FULL `participant`
 *    session + `{ ok: true, returning: true }`.
 *  - an unknown phone → a `verified` session + `{ ok: true, returning: false }`.
 *
 * `verifyOtp` itself is covered in @senu/core; here we stub it via the store so
 * the verify always succeeds and we exercise the returning-vs-new fork.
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

// A phone-hash → participant-id map the fake onboard store reads. The route
// hashes the proven phone with the pii salt, so the test seeds the SAME hash.
let participantsByPhoneHash: Map<string, string>;

vi.mock("../lib/stores", () => ({
  otpStore: () => ({}),
  otpProvider: () => ({}),
  onboardStore: () => ({
    async getParticipantIdByPhoneHash(phoneHash: string) {
      return participantsByPhoneHash.get(phoneHash) ?? null;
    },
  }),
}));

// Make verifyOtp always succeed; keep the real hashPii + findReturningParticipant
// + normalizeIndianPhone so the route's real hashing path runs.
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
  participantsByPhoneHash = new Map();
  vi.clearAllMocks();
});

describe("POST /api/otp/verify — returning sign-in fork (PART A)", () => {
  it("returning phone → participant session + returning:true", async () => {
    participantsByPhoneHash.set(PHONE_HASH, "participant_42");
    const res = await POST(req({ phone: RAW_PHONE, code: "123456" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ ok: true, returning: true });
    // Minted a FULL participant session, not a `verified` one.
    expect(setSessionCookie).toHaveBeenCalledWith({
      stage: "participant",
      phone: PHONE_E164,
      participantId: "participant_42",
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
