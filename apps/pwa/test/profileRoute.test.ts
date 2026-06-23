import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ParticipantProfile } from "../lib/stores.js";

/**
 * Route-level gate + privacy tests for /api/profile (participant Profile screen).
 * The session + store seams are mocked so the test asserts the ROUTE's contract:
 * a participant session is required, and — CRITICALLY — the returned profile is a
 * privacy-safe projection that NEVER leaks `phoneHash`, `upiVpaHash`, or the
 * encrypted alert number (ARCHITECTURE.md A7). The alert opt-in is exposed only
 * as a boolean.
 */

// --- mocks ----------------------------------------------------------------

let session: { stage: string; phone: string; participantId?: string } | null =
  null;

vi.mock("../lib/session", () => ({
  getSession: async () => session,
}));

const SAFE_PROFILE: ParticipantProfile = {
  college: "Anna University, Guindy",
  collegeType: "engineering",
  year: 3,
  city: "Chennai",
  lang: "ta",
  trustTier: "trusted",
  admissionStatus: "admitted",
  alertsOptIn: true,
  createdAt: new Date("2026-01-15T10:00:00.000Z").toISOString(),
};

let profileResult: ParticipantProfile | null = SAFE_PROFILE;

vi.mock("../lib/stores", () => ({
  getParticipantProfile: vi.fn(async () => profileResult),
}));

import { GET as profileGet } from "../app/api/profile/route.js";

const PARTICIPANT = { stage: "participant", phone: "+91", participantId: "p1" };

// Keys that must NEVER appear anywhere in the serialized response (raw PII / the
// reversible alert envelope). A7: only one-way hashes + a boolean ever leave.
const FORBIDDEN_KEYS = ["phoneHash", "upiVpaHash", "alertPhoneE164Enc"];

beforeEach(() => {
  session = null;
  profileResult = { ...SAFE_PROFILE };
  vi.clearAllMocks();
});

describe("GET /api/profile", () => {
  it("401s without a participant session", async () => {
    session = { stage: "verified", phone: "+91" }; // not yet a participant
    const res = await profileGet();
    expect(res.status).toBe(401);
  });

  it("401s when the session has no participantId", async () => {
    session = { stage: "participant", phone: "+91" }; // missing participantId
    const res = await profileGet();
    expect(res.status).toBe(401);
  });

  it("404s when the participant row is missing", async () => {
    session = PARTICIPANT;
    profileResult = null;
    const res = await profileGet();
    expect(res.status).toBe(404);
  });

  it("returns the safe profile shape for a participant", async () => {
    session = PARTICIPANT;
    const res = await profileGet();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.profile.college).toBe("Anna University, Guindy");
    expect(body.profile.admissionStatus).toBe("admitted");
    // alertsOptIn MUST be a plain boolean — never the envelope.
    expect(typeof body.profile.alertsOptIn).toBe("boolean");
    expect(body.profile.alertsOptIn).toBe(true);
  });

  it("NEVER leaks any hash or the alert envelope (mask check)", async () => {
    session = PARTICIPANT;
    const res = await profileGet();
    const raw = await res.text();
    const body = JSON.parse(raw);
    // No forbidden key anywhere in the JSON — string-level AND structural.
    for (const key of FORBIDDEN_KEYS) {
      expect(raw).not.toContain(key);
      expect(body.profile).not.toHaveProperty(key);
    }
    // Whitelist the profile's exact keys so a future field addition is reviewed.
    expect(Object.keys(body.profile).sort()).toEqual(
      [
        "admissionStatus",
        "alertsOptIn",
        "city",
        "college",
        "collegeType",
        "createdAt",
        "lang",
        "trustTier",
        "year",
      ].sort(),
    );
  });
});
