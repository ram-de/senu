import { describe, expect, it } from "vitest";
import {
  DuplicateParticipantError,
  type AdmissionConfig,
  type AdmissionDecisionResult,
  type AdmissionStore,
  type CreateAdmittedInput,
  type DemographicsSubmission,
  type ExistingAdmission,
  type FinalizeUpiInput,
  type FinalizeUpiOutcome,
  type OnboardStore,
  admitParticipant,
  decideAdmission,
  finalizeUpi,
  validateDemographics,
} from "../src/index.js";

const PII_SALT = "pii-test-salt";
const PHONE = "+919876543210";

function validDemographics(
  over: Partial<DemographicsSubmission> = {},
): DemographicsSubmission {
  return {
    college: "Anna University, Guindy",
    collegeType: "engineering",
    year: 2,
    city: "Chennai",
    lang: "en",
    ...over,
  };
}

// ---------------------------------------------------------------------------
// An in-memory AdmissionStore that mirrors the DB store's ATOMIC gate. JS is
// single-threaded, so `createWithAdmissionDecision` (read count → decide →
// insert) is a synchronous critical section — exactly the serialization the DB
// achieves with `FOR UPDATE` on the settings row. We model concurrency by firing
// many calls and asserting the admitted-count never exceeds the cap.
// ---------------------------------------------------------------------------

interface Row {
  participantId: string;
  phoneHash: string;
  status: "admitted" | "waitlisted";
  hasUpi: boolean;
  createdAt: Date;
}

class FakeAdmissionStore implements AdmissionStore {
  rows: Row[] = [];
  config: AdmissionConfig = { cap: 200, autoAdmit: false };
  private seq = 0;

  async getAdmissionConfig() {
    return this.config;
  }

  async getAdmissionByPhoneHash(
    phoneHash: string,
  ): Promise<ExistingAdmission | null> {
    const row = this.rows.find((r) => r.phoneHash === phoneHash);
    if (!row) return null;
    let waitlistPosition: number | null = null;
    if (row.status === "waitlisted") {
      waitlistPosition =
        this.rows.filter(
          (r) => r.status === "waitlisted" && r.createdAt < row.createdAt,
        ).length + 1;
    }
    return {
      participantId: row.participantId,
      status: row.status,
      hasUpi: row.hasUpi,
      waitlistPosition,
    };
  }

  async createWithAdmissionDecision(
    input: CreateAdmittedInput,
    now: Date,
  ): Promise<AdmissionDecisionResult> {
    // Dedup mirror (phone unique).
    if (this.rows.some((r) => r.phoneHash === input.phoneHash)) {
      throw new DuplicateParticipantError("phone");
    }
    // The critical section: count admitted → decide → insert (synchronous).
    const admittedCount = this.rows.filter(
      (r) => r.status === "admitted",
    ).length;
    const status = decideAdmission(admittedCount, this.config);
    const participantId = `participant_${++this.seq}`;
    const row: Row = {
      participantId,
      phoneHash: input.phoneHash,
      status,
      hasUpi: false,
      createdAt: now,
    };
    this.rows.push(row);
    let waitlistPosition: number | null = null;
    if (status === "waitlisted") {
      waitlistPosition =
        this.rows.filter(
          (r) =>
            r.status === "waitlisted" &&
            r.participantId !== participantId &&
            r.createdAt < now,
        ).length + 1;
    }
    return { participantId, status, waitlistPosition };
  }
}

// ---------------------------------------------------------------------------

describe("decideAdmission (pure)", () => {
  it("admits while under the cap (concierge mode, auto-admit OFF)", () => {
    const cfg: AdmissionConfig = { cap: 3, autoAdmit: false };
    expect(decideAdmission(0, cfg)).toBe("admitted");
    expect(decideAdmission(2, cfg)).toBe("admitted");
  });

  it("waitlists at/over the cap (concierge mode)", () => {
    const cfg: AdmissionConfig = { cap: 3, autoAdmit: false };
    expect(decideAdmission(3, cfg)).toBe("waitlisted");
    expect(decideAdmission(99, cfg)).toBe("waitlisted");
  });

  it("admits everyone when auto-admit is ON (scale mode — cap ignored)", () => {
    const cfg: AdmissionConfig = { cap: 1, autoAdmit: true };
    expect(decideAdmission(0, cfg)).toBe("admitted");
    expect(decideAdmission(1000, cfg)).toBe("admitted");
  });

  it("cap 0 waitlists every concierge signup", () => {
    expect(decideAdmission(0, { cap: 0, autoAdmit: false })).toBe("waitlisted");
  });
});

describe("validateDemographics", () => {
  it("accepts a complete valid submission (no UPI required)", () => {
    expect(validateDemographics(validDemographics()).ok).toBe(true);
  });
  it("rejects a bad college type + out-of-range year + empty city", () => {
    const res = validateDemographics(
      validDemographics({ collegeType: "medical", year: 9, city: "" }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors).toContain("invalid_college_type");
      expect(res.errors).toContain("invalid_year");
      expect(res.errors).toContain("city_required");
    }
  });
});

describe("admitParticipant — admit under cap", () => {
  it("admits a new signup while under the cap, status=admitted", async () => {
    const store = new FakeAdmissionStore();
    store.config = { cap: 2, autoAdmit: false };
    const res = await admitParticipant(
      { phoneE164: PHONE, demographics: validDemographics() },
      { store, piiSalt: PII_SALT },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.resumed).toBe(false);
    expect(res.result.status).toBe("admitted");
    expect(res.result.waitlistPosition).toBeNull();
  });
});

describe("admitParticipant — waitlist at cap + FIFO position", () => {
  it("waitlists once the cap is reached and reports the FIFO position", async () => {
    const store = new FakeAdmissionStore();
    store.config = { cap: 2, autoAdmit: false };
    // Two admits fill the cap.
    await admitParticipant(
      { phoneE164: "+919000000001", demographics: validDemographics() },
      { store, piiSalt: PII_SALT, now: () => new Date(1000) },
    );
    await admitParticipant(
      { phoneE164: "+919000000002", demographics: validDemographics() },
      { store, piiSalt: PII_SALT, now: () => new Date(2000) },
    );
    // The 3rd waitlists at #1.
    const third = await admitParticipant(
      { phoneE164: "+919000000003", demographics: validDemographics() },
      { store, piiSalt: PII_SALT, now: () => new Date(3000) },
    );
    expect(third.ok).toBe(true);
    if (!third.ok) return;
    expect(third.result.status).toBe("waitlisted");
    expect(third.result.waitlistPosition).toBe(1);

    // The 4th waitlists at #2 (FIFO by signup time).
    const fourth = await admitParticipant(
      { phoneE164: "+919000000004", demographics: validDemographics() },
      { store, piiSalt: PII_SALT, now: () => new Date(4000) },
    );
    if (!fourth.ok) return;
    expect(fourth.result.waitlistPosition).toBe(2);
  });
});

describe("waitlist FIFO ordering under serialized inserts (clock_timestamp fix)", () => {
  // Models the DB store's fix: under the settings FOR UPDATE lock, createdAt is
  // stamped via clock_timestamp() AT INSERT TIME (not transaction-start now()),
  // so the row order under the lock == created_at order. listWaitlist orders by
  // (createdAt, id) — the deterministic tie-breaker. This fake stamps a strictly-
  // increasing createdAt per insert IN insertion order, and crucially IGNORES the
  // supplied `now` for ordering — so even when `now` arrives OUT OF ORDER (the
  // transaction-start skew the fix corrects), the waitlist lists in SIGNUP order.
  class FifoWaitlistStore implements AdmissionStore {
    rows: Array<{ participantId: string; createdAt: Date }> = [];
    private clock = 0;
    private seq = 0;
    async getAdmissionConfig() {
      return { cap: 0, autoAdmit: false }; // every signup waitlists
    }
    async getAdmissionByPhoneHash(): Promise<ExistingAdmission | null> {
      return null;
    }
    async createWithAdmissionDecision(
      _input: CreateAdmittedInput,
      _now: Date,
    ): Promise<AdmissionDecisionResult> {
      const participantId = `participant_${++this.seq}`;
      // Stamp at INSERT time under the (synchronous) critical section — mirrors
      // clock_timestamp() under the lock, independent of the supplied `now`.
      const createdAt = new Date(++this.clock);
      this.rows.push({ participantId, createdAt });
      return { participantId, status: "waitlisted", waitlistPosition: this.rows.length };
    }
    /** Mirror the DB listWaitlist ordering: (createdAt, id) ascending. */
    listWaitlist(): string[] {
      return [...this.rows]
        .sort(
          (a, b) =>
            a.createdAt.getTime() - b.createdAt.getTime() ||
            a.participantId.localeCompare(b.participantId),
        )
        .map((r) => r.participantId);
    }
  }

  it("lists the waitlist in signup (insert) order even when `now` is out of order", async () => {
    const store = new FifoWaitlistStore();
    // Three signups arrive in order A, B, C — but their transaction-start `now`
    // values are SHUFFLED (the skew a lock-wait introduces). The fix stamps
    // createdAt at insert time, so listing must still be A, B, C.
    const order = [
      { phone: "+919000000001", now: new Date(3000) }, // A (latest now)
      { phone: "+919000000002", now: new Date(1000) }, // B (earliest now)
      { phone: "+919000000003", now: new Date(2000) }, // C
    ];
    const ids: string[] = [];
    for (const s of order) {
      const res = await admitParticipant(
        { phoneE164: s.phone, demographics: validDemographics() },
        { store, piiSalt: PII_SALT, now: () => s.now },
      );
      if (res.ok) ids.push(res.result.participantId);
    }
    // FIFO == insertion order, NOT `now` order.
    expect(store.listWaitlist()).toEqual(ids);
  });
});

describe("admitParticipant — atomic cap is NEVER overshot by concurrent admits", () => {
  it("never admits more than the cap under a flood of concurrent signups", async () => {
    const store = new FakeAdmissionStore();
    const CAP = 5;
    store.config = { cap: CAP, autoAdmit: false };
    // Fire 50 concurrent signups. The store's read-decide-insert is a synchronous
    // critical section (mirroring the DB's FOR UPDATE serialization), so the
    // admitted-count can never exceed the cap no matter the interleaving.
    await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        admitParticipant(
          {
            phoneE164: `+9190000${String(i).padStart(5, "0")}`,
            demographics: validDemographics(),
          },
          { store, piiSalt: PII_SALT, now: () => new Date(i) },
        ),
      ),
    );
    const admitted = store.rows.filter((r) => r.status === "admitted").length;
    const waitlisted = store.rows.filter((r) => r.status === "waitlisted").length;
    expect(admitted).toBe(CAP);
    expect(waitlisted).toBe(50 - CAP);
  });
});

describe("admitParticipant — auto-admit ON admits directly (cap ignored)", () => {
  it("admits beyond the cap when auto-admit is ON", async () => {
    const store = new FakeAdmissionStore();
    store.config = { cap: 1, autoAdmit: true };
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        admitParticipant(
          {
            phoneE164: `+9191000${String(i).padStart(5, "0")}`,
            demographics: validDemographics(),
          },
          { store, piiSalt: PII_SALT, now: () => new Date(i) },
        ),
      ),
    );
    expect(store.rows.filter((r) => r.status === "admitted").length).toBe(10);
    expect(store.rows.filter((r) => r.status === "waitlisted").length).toBe(0);
  });
});

describe("admitParticipant — dedup / resume of a returning participant", () => {
  it("returns the existing decision WITHOUT writing again (resumed:true)", async () => {
    const store = new FakeAdmissionStore();
    store.config = { cap: 1, autoAdmit: false };
    const first = await admitParticipant(
      { phoneE164: PHONE, demographics: validDemographics() },
      { store, piiSalt: PII_SALT },
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const rowsAfterFirst = store.rows.length;

    const again = await admitParticipant(
      { phoneE164: PHONE, demographics: validDemographics() },
      { store, piiSalt: PII_SALT },
    );
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.resumed).toBe(true);
    expect(again.result.participantId).toBe(first.result.participantId);
    expect(again.result.status).toBe(first.result.status);
    // No second row written for the same phone.
    expect(store.rows.length).toBe(rowsAfterFirst);
  });

  it("a returning waitlisted user resumes with their saved position", async () => {
    const store = new FakeAdmissionStore();
    store.config = { cap: 0, autoAdmit: false }; // every signup waitlists
    await admitParticipant(
      { phoneE164: "+919000000001", demographics: validDemographics() },
      { store, piiSalt: PII_SALT, now: () => new Date(1000) },
    );
    await admitParticipant(
      { phoneE164: PHONE, demographics: validDemographics() },
      { store, piiSalt: PII_SALT, now: () => new Date(2000) },
    );
    const resume = await admitParticipant(
      { phoneE164: PHONE, demographics: validDemographics() },
      { store, piiSalt: PII_SALT },
    );
    if (!resume.ok) return;
    expect(resume.resumed).toBe(true);
    expect(resume.result.status).toBe("waitlisted");
    expect(resume.result.waitlistPosition).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// finalizeUpi — admitted participant supplies UPI + consent (no demographics)
// ---------------------------------------------------------------------------

// Mirrors the DB store's finalizeUpi boundary invariants: it locks the
// participant row, enforces admitted-only, is idempotent on a re-submit, and
// distinguishes a real VPA clash from an already-finalized double-submit.
interface FakeParticipant {
  status: "admitted" | "waitlisted";
  hasUpi: boolean;
}

class FakeFinalizeStore implements Pick<OnboardStore, "finalizeUpi"> {
  finalized: FinalizeUpiInput[] = [];
  seenVpa = new Set<string>();
  // participantId → admission state. Unknown ids default to admitted+no-UPI so
  // the existing happy-path tests (which never seed) keep working.
  participants = new Map<string, FakeParticipant>();

  seed(id: string, p: FakeParticipant) {
    this.participants.set(id, p);
  }

  async finalizeUpi(input: FinalizeUpiInput): Promise<FinalizeUpiOutcome> {
    const p = this.participants.get(input.participantId) ?? {
      status: "admitted" as const,
      hasUpi: false,
    };
    // Boundary invariant: only an admitted participant may finalize.
    if (p.status !== "admitted") return { outcome: "not_admitted" };
    // Idempotent re-submit by an already-finalized participant.
    if (p.hasUpi) return { outcome: "already_finalized" };
    // A genuine VPA clash with ANOTHER participant.
    if (this.seenVpa.has(input.upiVpaHash)) {
      throw new DuplicateParticipantError("vpa");
    }
    this.seenVpa.add(input.upiVpaHash);
    p.hasUpi = true;
    this.participants.set(input.participantId, p);
    this.finalized.push(input);
    return { outcome: "finalized" };
  }
}

describe("finalizeUpi (issue #42 — admitted UPI step)", () => {
  const deps = (store: FakeFinalizeStore) => ({
    store: store as unknown as OnboardStore,
    piiSalt: PII_SALT,
  });

  it("writes the VPA hash + consent for a valid submission", async () => {
    const store = new FakeFinalizeStore();
    const res = await finalizeUpi(
      {
        participantId: "participant_1",
        phoneE164: PHONE,
        submission: { upiVpa: "ananya@okhdfc", consent: true, eighteenPlus: true },
        ip: "1.2.3.4",
      },
      deps(store),
    );
    expect(res.ok).toBe(true);
    expect(store.finalized).toHaveLength(1);
    const f = store.finalized[0]!;
    expect(f.participantId).toBe("participant_1");
    expect(f.eighteenPlus).toBe(true);
    // The raw VPA never crosses the store boundary — only its salted hash.
    expect(f.upiVpaHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(store.finalized)).not.toContain("ananya@okhdfc");
  });

  it("rejects an invalid VPA / missing consent / under-18 (no write)", async () => {
    const store = new FakeFinalizeStore();
    const bad = await finalizeUpi(
      {
        participantId: "p",
        phoneE164: PHONE,
        submission: { upiVpa: "not-a-vpa", consent: false, eighteenPlus: false },
        ip: null,
      },
      deps(store),
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok && "errors" in bad) {
      expect(bad.errors).toContain("invalid_vpa");
      expect(bad.errors).toContain("consent_required");
      expect(bad.errors).toContain("under_18");
    }
    expect(store.finalized).toHaveLength(0);
  });

  it("surfaces a GENUINE VPA conflict (two participants, same VPA) as a vpa conflict", async () => {
    const store = new FakeFinalizeStore();
    await finalizeUpi(
      {
        participantId: "p1",
        phoneE164: PHONE,
        submission: { upiVpa: "shared@okhdfc", consent: true, eighteenPlus: true },
        ip: null,
      },
      deps(store),
    );
    const dup = await finalizeUpi(
      {
        participantId: "p2",
        phoneE164: "+919000000009",
        submission: { upiVpa: "shared@okhdfc", consent: true, eighteenPlus: true },
        ip: null,
      },
      deps(store),
    );
    expect(dup.ok).toBe(false);
    // Distinct from a consent/already-finalized clash: this is a true VPA clash.
    if (!dup.ok && "conflict" in dup) expect(dup.conflict).toBe("vpa");
  });

  it("a WAITLISTED participant cannot finalize UPI → not_admitted (no write)", async () => {
    const store = new FakeFinalizeStore();
    store.seed("p_wait", { status: "waitlisted", hasUpi: false });
    const res = await finalizeUpi(
      {
        participantId: "p_wait",
        phoneE164: PHONE,
        submission: { upiVpa: "ananya@okhdfc", consent: true, eighteenPlus: true },
        ip: null,
      },
      deps(store),
    );
    expect(res.ok).toBe(false);
    if (!res.ok && "reason" in res) expect(res.reason).toBe("not_admitted");
    // Defense-in-depth: nothing written, the VPA was never claimed.
    expect(store.finalized).toHaveLength(0);
    expect(store.seenVpa.size).toBe(0);
  });

  it("a double-submit by an already-finalized admitted participant is IDEMPOTENT (success, no misleading conflict)", async () => {
    const store = new FakeFinalizeStore();
    store.seed("p_done", { status: "admitted", hasUpi: false });
    const first = await finalizeUpi(
      {
        participantId: "p_done",
        phoneE164: PHONE,
        submission: { upiVpa: "ananya@okhdfc", consent: true, eighteenPlus: true },
        ip: null,
      },
      deps(store),
    );
    expect(first.ok).toBe(true);
    // Re-submit (e.g. a refresh / double-tap) — same participant, same VPA.
    const again = await finalizeUpi(
      {
        participantId: "p_done",
        phoneE164: PHONE,
        submission: { upiVpa: "ananya@okhdfc", consent: true, eighteenPlus: true },
        ip: null,
      },
      deps(store),
    );
    // Idempotent: reports success, NOT a (misleading) vpa conflict, and writes once.
    expect(again.ok).toBe(true);
    expect(store.finalized).toHaveLength(1);
  });
});
