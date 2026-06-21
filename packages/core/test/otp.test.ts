import { describe, expect, it } from "vitest";
import {
  DevOtpProvider,
  OTP_MAX_ATTEMPTS,
  OTP_RATE_MAX,
  type OtpDeps,
  type OtpRecord,
  type OtpStore,
  hashPii,
  requestOtp,
  verifyOtp,
} from "../src/index.js";

const OTP_SALT = "otp-test-salt";
const PII_SALT = "pii-test-salt";
const PHONE = "+919876543210";
const phoneHash = () => hashPii(PHONE, PII_SALT);

/** In-memory OtpStore — no DB, no network. */
class FakeOtpStore implements OtpStore {
  codes = new Map<string, OtpRecord>();
  requests: Array<{ phoneHash: string; at: Date }> = [];

  async putCode(record: OtpRecord) {
    this.codes.set(record.phoneHash, { ...record });
  }
  async getCode(ph: string) {
    const r = this.codes.get(ph);
    return r ? { ...r } : null;
  }
  async incrementAttempts(ph: string) {
    const r = this.codes.get(ph);
    if (!r) return 0;
    r.attempts += 1;
    return r.attempts;
  }
  async deleteCode(ph: string) {
    this.codes.delete(ph);
  }
  async countRecentRequests(ph: string, since: Date) {
    return this.requests.filter(
      (r) => r.phoneHash === ph && r.at.getTime() >= since.getTime(),
    ).length;
  }
  async recordRequest(ph: string, at: Date) {
    this.requests.push({ phoneHash: ph, at });
  }
}

function makeDeps(
  overrides: Partial<OtpDeps> & { store?: FakeOtpStore } = {},
): OtpDeps & { store: FakeOtpStore; provider: DevOtpProvider } {
  const store = overrides.store ?? new FakeOtpStore();
  const provider = (overrides.provider as DevOtpProvider) ?? new DevOtpProvider();
  return {
    store,
    provider,
    otpSalt: OTP_SALT,
    ...(overrides.now ? { now: overrides.now } : {}),
    ...(overrides.generateCode ? { generateCode: overrides.generateCode } : {}),
  } as OtpDeps & { store: FakeOtpStore; provider: DevOtpProvider };
}

describe("requestOtp", () => {
  it("stores a HASHED code (never the raw code) and sends the plaintext to the provider", async () => {
    const deps = makeDeps({ generateCode: () => "123456" });
    const res = await requestOtp(
      { phoneHash: phoneHash(), phoneE164: PHONE },
      deps,
    );

    expect(res.ok).toBe(true);
    // DevOtpProvider received the plaintext code.
    expect(deps.provider.lastCodeFor(PHONE)).toBe("123456");
    // Storage holds only a hash — the raw code is nowhere in it.
    const stored = deps.store.codes.get(phoneHash());
    expect(stored).toBeDefined();
    expect(stored?.codeHash).not.toBe("123456");
    expect(JSON.stringify([...deps.store.codes.values()])).not.toContain(
      "123456",
    );
  });

  it("rate-limits rapid repeat requests for the same phone", async () => {
    const deps = makeDeps({ generateCode: () => "000000" });
    for (let i = 0; i < OTP_RATE_MAX; i++) {
      const r = await requestOtp(
        { phoneHash: phoneHash(), phoneE164: PHONE },
        deps,
      );
      expect(r.ok).toBe(true);
    }
    const blocked = await requestOtp(
      { phoneHash: phoneHash(), phoneE164: PHONE },
      deps,
    );
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.reason).toBe("rate_limited");
  });

  it("does not store the raw phone number", async () => {
    const deps = makeDeps({ generateCode: () => "424242" });
    await requestOtp({ phoneHash: phoneHash(), phoneE164: PHONE }, deps);
    const dump = JSON.stringify([
      ...deps.store.codes.values(),
      ...deps.store.requests,
    ]);
    expect(dump).not.toContain(PHONE);
    expect(dump).not.toContain("9876543210");
  });
});

describe("verifyOtp", () => {
  async function seed(code: string, now = new Date()) {
    const deps = makeDeps({ generateCode: () => code, now: () => now });
    await requestOtp({ phoneHash: phoneHash(), phoneE164: PHONE }, deps);
    return deps;
  }

  it("accepts the correct code", async () => {
    const deps = await seed("135790");
    const res = await verifyOtp({ phoneHash: phoneHash(), code: "135790" }, deps);
    expect(res.ok).toBe(true);
    // Code is burned after success (no replay).
    expect(deps.store.codes.has(phoneHash())).toBe(false);
  });

  it("rejects a wrong code and increments the attempt counter", async () => {
    const deps = await seed("111111");
    const res = await verifyOtp({ phoneHash: phoneHash(), code: "222222" }, deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("wrong_code");
    expect(deps.store.codes.get(phoneHash())?.attempts).toBe(1);
  });

  it("rejects an expired code", async () => {
    const t0 = new Date("2026-01-01T00:00:00Z");
    const deps = await seed("999999", t0);
    // 10 minutes later — past the 5-minute TTL.
    const later = new Date(t0.getTime() + 10 * 60 * 1000);
    const res = await verifyOtp(
      { phoneHash: phoneHash(), code: "999999" },
      makeDeps({ store: deps.store, now: () => later }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("expired");
  });

  it("rejects after too many attempts and burns the code", async () => {
    const deps = await seed("777777");
    for (let i = 0; i < OTP_MAX_ATTEMPTS - 1; i++) {
      const r = await verifyOtp({ phoneHash: phoneHash(), code: "000001" }, deps);
      expect(r.ok).toBe(false);
    }
    // The next wrong attempt hits the ceiling.
    const burned = await verifyOtp(
      { phoneHash: phoneHash(), code: "000001" },
      deps,
    );
    expect(burned.ok).toBe(false);
    if (!burned.ok) expect(burned.reason).toBe("too_many_attempts");
    expect(deps.store.codes.has(phoneHash())).toBe(false);

    // Even the CORRECT code now fails — the code is gone.
    const after = await verifyOtp(
      { phoneHash: phoneHash(), code: "777777" },
      deps,
    );
    expect(after.ok).toBe(false);
    if (!after.ok) expect(after.reason).toBe("no_code");
  });

  it("rejects when no code was ever requested", async () => {
    const res = await verifyOtp(
      { phoneHash: phoneHash(), code: "000000" },
      makeDeps(),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("no_code");
  });
});
