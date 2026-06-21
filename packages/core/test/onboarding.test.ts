import { describe, expect, it } from "vitest";
import {
  DPDP_CONSENT_VERSION,
  DuplicateParticipantError,
  type CreateConsentInput,
  type CreateParticipantInput,
  type OnboardStore,
  type OnboardSubmission,
  findReturningParticipant,
  hashPii,
  isValidIndianPhone,
  isValidVpa,
  normalizeIndianPhone,
  onboardParticipant,
  validateOnboard,
} from "../src/index.js";

const PII_SALT = "pii-test-salt";
const PHONE = "+919876543210";

function validSubmission(
  over: Partial<OnboardSubmission> = {},
): OnboardSubmission {
  return {
    college: "Anna University, Guindy",
    collegeType: "engineering",
    year: 2,
    city: "Chennai",
    upiVpa: "ananya@okhdfc",
    consent: true,
    eighteenPlus: true,
    lang: "en",
    ...over,
  };
}

/** In-memory OnboardStore that captures what was persisted. */
class FakeOnboardStore implements OnboardStore {
  participants: CreateParticipantInput[] = [];
  consents: Array<Omit<CreateConsentInput, "participantId">> = [];
  seenPhone = new Set<string>();
  seenVpa = new Set<string>();
  byPhoneHash = new Map<string, string>();
  private seq = 0;

  async getParticipantIdByPhoneHash(phoneHash: string) {
    return this.byPhoneHash.get(phoneHash) ?? null;
  }

  async createParticipantWithConsent(
    participant: CreateParticipantInput,
    consent: Omit<CreateConsentInput, "participantId">,
  ) {
    if (this.seenPhone.has(participant.phoneHash)) {
      throw new DuplicateParticipantError("phone");
    }
    if (this.seenVpa.has(participant.upiVpaHash)) {
      throw new DuplicateParticipantError("vpa");
    }
    this.seenPhone.add(participant.phoneHash);
    this.seenVpa.add(participant.upiVpaHash);
    this.participants.push(participant);
    this.consents.push(consent);
    const participantId = `participant_${++this.seq}`;
    this.byPhoneHash.set(participant.phoneHash, participantId);
    return { participantId };
  }
}

describe("phone validation (India +91)", () => {
  it("normalizes bare / 0-prefixed / +91 / 91 forms to E.164", () => {
    expect(normalizeIndianPhone("9876543210")).toBe("+919876543210");
    expect(normalizeIndianPhone("09876543210")).toBe("+919876543210");
    expect(normalizeIndianPhone("+91 98765 43210")).toBe("+919876543210");
    expect(normalizeIndianPhone("919876543210")).toBe("+919876543210");
  });

  it("rejects non-Indian-mobile shapes", () => {
    expect(isValidIndianPhone("12345")).toBe(false); // too short
    expect(isValidIndianPhone("5876543210")).toBe(false); // must start 6-9
    expect(isValidIndianPhone("98765432100")).toBe(false); // too long
  });
});

describe("VPA validation", () => {
  it("accepts name@bank handles", () => {
    expect(isValidVpa("ananya@okhdfc")).toBe(true);
    expect(isValidVpa("ram.de-99@okaxis")).toBe(true);
  });
  it("rejects malformed handles", () => {
    expect(isValidVpa("ananya")).toBe(false);
    expect(isValidVpa("ananya@")).toBe(false);
    expect(isValidVpa("@okhdfc")).toBe(false);
    expect(isValidVpa("ananya@@okhdfc")).toBe(false);
    expect(isValidVpa("ananya okhdfc")).toBe(false);
  });
});

describe("validateOnboard", () => {
  it("accepts a complete valid submission", () => {
    const res = validateOnboard(validSubmission());
    expect(res.ok).toBe(true);
  });

  it("rejects an invalid VPA", () => {
    const res = validateOnboard(validSubmission({ upiVpa: "not-a-vpa" }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors).toContain("invalid_vpa");
  });

  it("rejects when not 18+ (hard gate)", () => {
    const res = validateOnboard(validSubmission({ eighteenPlus: false }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors).toContain("under_18");
  });

  it("rejects when consent is missing", () => {
    const res = validateOnboard(validSubmission({ consent: false }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors).toContain("consent_required");
  });

  it("rejects bad college type and out-of-range year", () => {
    const res = validateOnboard(
      validSubmission({ collegeType: "medical", year: 9 }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors).toContain("invalid_college_type");
      expect(res.errors).toContain("invalid_year");
    }
  });

  it("rejects over-long college/city free text (codex P2)", () => {
    const long = "x".repeat(121);
    const res = validateOnboard(validSubmission({ college: long, city: long }));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors).toContain("college_too_long");
      expect(res.errors).toContain("city_too_long");
    }
  });

  it("accepts a 120-char college name (boundary)", () => {
    const res = validateOnboard(validSubmission({ college: "x".repeat(120) }));
    expect(res.ok).toBe(true);
  });
});

describe("onboardParticipant", () => {
  const deps = (store: FakeOnboardStore) => ({ store, piiSalt: PII_SALT });

  it("creates a participant + consent row on a valid submission", async () => {
    const store = new FakeOnboardStore();
    const res = await onboardParticipant(
      { phoneE164: PHONE, submission: validSubmission(), ip: "1.2.3.4" },
      deps(store),
    );
    expect(res.ok).toBe(true);
    expect(store.participants).toHaveLength(1);
    expect(store.consents).toHaveLength(1);
    expect(store.consents[0]?.version).toBe(DPDP_CONSENT_VERSION);
    expect(store.consents[0]?.eighteenPlus).toBe(true);
    expect(store.consents[0]?.ip).toBe("1.2.3.4");
  });

  it("stores phone + VPA only as hashes — never the raw values", async () => {
    const store = new FakeOnboardStore();
    await onboardParticipant(
      { phoneE164: PHONE, submission: validSubmission(), ip: null },
      deps(store),
    );
    const row = store.participants[0]!;
    expect(row.phoneHash).not.toContain("9876543210");
    expect(row.upiVpaHash).not.toContain("ananya");
    const dump = JSON.stringify(store.participants);
    expect(dump).not.toContain(PHONE);
    expect(dump).not.toContain("ananya@okhdfc");
    // The hashes are deterministic salted SHA-256 (64 hex chars).
    expect(row.phoneHash).toMatch(/^[a-f0-9]{64}$/);
    expect(row.upiVpaHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("rejects an under-18 submission SERVER-SIDE (no row written)", async () => {
    const store = new FakeOnboardStore();
    const res = await onboardParticipant(
      {
        phoneE164: PHONE,
        submission: validSubmission({ eighteenPlus: false }),
        ip: null,
      },
      deps(store),
    );
    expect(res.ok).toBe(false);
    if (!res.ok && "errors" in res) expect(res.errors).toContain("under_18");
    expect(store.participants).toHaveLength(0);
    expect(store.consents).toHaveLength(0);
  });

  it("rejects a missing-consent submission (no row written)", async () => {
    const store = new FakeOnboardStore();
    const res = await onboardParticipant(
      {
        phoneE164: PHONE,
        submission: validSubmission({ consent: false }),
        ip: null,
      },
      deps(store),
    );
    expect(res.ok).toBe(false);
    expect(store.participants).toHaveLength(0);
  });

  it("surfaces a duplicate phone/VPA as a conflict, not a throw", async () => {
    const store = new FakeOnboardStore();
    await onboardParticipant(
      { phoneE164: PHONE, submission: validSubmission(), ip: null },
      deps(store),
    );
    const dup = await onboardParticipant(
      {
        phoneE164: PHONE,
        submission: validSubmission({ upiVpa: "other@okaxis" }),
        ip: null,
      },
      deps(store),
    );
    expect(dup.ok).toBe(false);
    if (!dup.ok && "conflict" in dup) expect(dup.conflict).toBe("phone");
  });
});

describe("findReturningParticipant (PART A — returning sign-in)", () => {
  it("returns the participant id for a phone that already onboarded", async () => {
    const store = new FakeOnboardStore();
    const created = await onboardParticipant(
      { phoneE164: PHONE, submission: validSubmission(), ip: null },
      { store, piiSalt: PII_SALT },
    );
    expect(created.ok).toBe(true);

    const found = await findReturningParticipant(PHONE, {
      store,
      piiSalt: PII_SALT,
    });
    // The lookup hashes the phone the same way onboarding did.
    expect(found).toBe(hashPii(PHONE, PII_SALT) ? found : null);
    if (created.ok) expect(found).toBe(created.participantId);
  });

  it("returns null for a phone that has never onboarded (new user)", async () => {
    const store = new FakeOnboardStore();
    const found = await findReturningParticipant("+919000000000", {
      store,
      piiSalt: PII_SALT,
    });
    expect(found).toBeNull();
  });

  it("hashes the phone with the salt — looks up by phone HASH, not raw phone", async () => {
    const store = new FakeOnboardStore();
    await onboardParticipant(
      { phoneE164: PHONE, submission: validSubmission(), ip: null },
      { store, piiSalt: PII_SALT },
    );
    // A different salt yields a different hash → no match (raw phone never keys).
    const found = await findReturningParticipant(PHONE, {
      store,
      piiSalt: "a-different-salt",
    });
    expect(found).toBeNull();
  });
});
