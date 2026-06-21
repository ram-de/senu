import { createHash, randomInt, timingSafeEqual } from "node:crypto";

/**
 * WhatsApp OTP core logic (ARCHITECTURE.md A2 — custom WhatsApp Cloud API OTP,
 * NOT Supabase phone-SMS). Pure with respect to IO: the request/verify services
 * touch storage only through the injected `OtpStore`, and the wire (WhatsApp) only
 * through the injected `OtpProvider`. No network or DB ever opens here — the same
 * code runs under in-memory fakes in tests.
 *
 * The raw 6-digit code is NEVER persisted; only its salted SHA-256 hash + expiry +
 * an attempt counter are stored. Verification is constant-time on the hash.
 */

export const OTP_CODE_LENGTH = 6;
/** Code lifetime — short, because WhatsApp delivery is fast. */
export const OTP_TTL_MS = 5 * 60 * 1000;
/** Max verify attempts before the code is burned (brute-force ceiling). */
export const OTP_MAX_ATTEMPTS = 5;
/** Per-phone request rate-limit window + ceiling (anti-pump). */
export const OTP_RATE_WINDOW_MS = 60 * 1000;
export const OTP_RATE_MAX = 3;
/** Resend cooldown surfaced to the UI (also enforced by the rate-limit). */
export const OTP_RESEND_COOLDOWN_S = 30;

/** The injected wire: sends a code to a phone over WhatsApp (or records it in dev). */
export interface OtpProvider {
  /** `phoneE164` is the full +91… number; `code` is the plaintext 6 digits. */
  send(phoneE164: string, code: string): Promise<void>;
}

/** A stored OTP record — code is hashed, never raw. */
export interface OtpRecord {
  phoneHash: string;
  codeHash: string;
  expiresAt: Date;
  attempts: number;
  createdAt: Date;
}

/**
 * Storage seam for OTP codes + the per-phone request log used for rate-limiting.
 * `packages/db` provides a Drizzle-backed impl; tests provide an in-memory fake.
 */
export interface OtpStore {
  /** Upsert the active code for a phone (replaces any prior unexpired code). */
  putCode(record: OtpRecord): Promise<void>;
  /** The currently active (latest) code for a phone, or null. */
  getCode(phoneHash: string): Promise<OtpRecord | null>;
  /** Bump the attempt counter; returns the new count. */
  incrementAttempts(phoneHash: string): Promise<number>;
  /** Delete the code (on success or burn). */
  deleteCode(phoneHash: string): Promise<void>;
  /** Count requests for a phone since `since` (rate-limit window). */
  countRecentRequests(phoneHash: string, since: Date): Promise<number>;
  /** Record that a request happened now (for the rate-limit window). */
  recordRequest(phoneHash: string, at: Date): Promise<void>;
}

/** Generate a cryptographically-random zero-padded 6-digit code. */
export function generateOtpCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(OTP_CODE_LENGTH, "0");
}

/** Salted SHA-256 of an OTP code. The salt is the deployment OTP salt env. */
export function hashOtpCode(code: string, salt: string): string {
  return createHash("sha256").update(`${salt}:otp:${code}`).digest("hex");
}

function constantTimeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export interface OtpDeps {
  store: OtpStore;
  provider: OtpProvider;
  /** Salt for hashing the OTP code (NOT the PII salt). */
  otpSalt: string;
  now?: () => Date;
  /** Override only in tests; defaults to a CSPRNG code. */
  generateCode?: () => string;
}

export type RequestOtpResult =
  | { ok: true; resendInS: number }
  | { ok: false; reason: "rate_limited"; retryAfterS: number };

/**
 * Generate, hash, store, and send an OTP for `phoneHash` (already a salted hash —
 * the raw phone never reaches storage). Rate-limited per phone. The plaintext code
 * is handed to the provider exactly once and never returned to the caller.
 */
export async function requestOtp(
  input: { phoneHash: string; phoneE164: string },
  deps: OtpDeps,
): Promise<RequestOtpResult> {
  const now = deps.now?.() ?? new Date();
  const windowStart = new Date(now.getTime() - OTP_RATE_WINDOW_MS);

  const recent = await deps.store.countRecentRequests(
    input.phoneHash,
    windowStart,
  );
  if (recent >= OTP_RATE_MAX) {
    return { ok: false, reason: "rate_limited", retryAfterS: OTP_RESEND_COOLDOWN_S };
  }

  const code = (deps.generateCode ?? generateOtpCode)();
  const record: OtpRecord = {
    phoneHash: input.phoneHash,
    codeHash: hashOtpCode(code, deps.otpSalt),
    expiresAt: new Date(now.getTime() + OTP_TTL_MS),
    attempts: 0,
    createdAt: now,
  };

  await deps.store.putCode(record);
  await deps.store.recordRequest(input.phoneHash, now);
  // Send AFTER persisting so a delivered code is always verifiable.
  await deps.provider.send(input.phoneE164, code);

  return { ok: true, resendInS: OTP_RESEND_COOLDOWN_S };
}

export type VerifyOtpResult =
  | { ok: true }
  | {
      ok: false;
      reason: "no_code" | "expired" | "too_many_attempts" | "wrong_code";
    };

/**
 * Verify a presented code for `phoneHash`. Enforces expiry and max-attempts, uses
 * constant-time hash comparison, and burns the code on success or attempt-exhaust.
 */
export async function verifyOtp(
  input: { phoneHash: string; code: string },
  deps: OtpDeps,
): Promise<VerifyOtpResult> {
  const now = deps.now?.() ?? new Date();
  const record = await deps.store.getCode(input.phoneHash);

  if (!record) return { ok: false, reason: "no_code" };

  if (record.expiresAt.getTime() <= now.getTime()) {
    await deps.store.deleteCode(input.phoneHash);
    return { ok: false, reason: "expired" };
  }

  if (record.attempts >= OTP_MAX_ATTEMPTS) {
    await deps.store.deleteCode(input.phoneHash);
    return { ok: false, reason: "too_many_attempts" };
  }

  const presentedHash = hashOtpCode(input.code, deps.otpSalt);
  if (!constantTimeEqualHex(record.codeHash, presentedHash)) {
    const attempts = await deps.store.incrementAttempts(input.phoneHash);
    if (attempts >= OTP_MAX_ATTEMPTS) {
      await deps.store.deleteCode(input.phoneHash);
      return { ok: false, reason: "too_many_attempts" };
    }
    return { ok: false, reason: "wrong_code" };
  }

  // Success — burn the code so it can't be replayed.
  await deps.store.deleteCode(input.phoneHash);
  return { ok: true };
}
