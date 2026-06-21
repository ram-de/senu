import "server-only";
import {
  DevOtpProvider,
  DuplicateParticipantError,
  type CreateConsentInput,
  type CreateParticipantInput,
  type OnboardStore,
  type OtpProvider,
  type OtpRecord,
  type OtpStore,
  selectOtpProvider,
} from "@senu/core";
import { createDb, createOnboardStore, createOtpStore } from "@senu/db";

/**
 * Storage + provider wiring for the onboarding API routes.
 *
 * With DATABASE_URL set, real Drizzle-backed stores are used. Without it (local
 * `next dev` / CI smoke), an in-memory fallback keeps the flow runnable — no DB
 * required to demo onboarding. The OTP provider is the env-selected one
 * (WhatsApp in prod; DevOtpProvider otherwise), shared as a singleton so a
 * dev-only "peek the code" endpoint can read what was sent.
 */

let _db: ReturnType<typeof createDb> | null = null;
function db() {
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  if (!_db) _db = createDb(url);
  return _db;
}

// --- OTP provider (singleton) -------------------------------------------

const gp = globalThis as { __senuOtpProvider?: OtpProvider };
export function otpProvider(): OtpProvider {
  // Pinned on globalThis: each Next route has its own module graph, so a plain
  // module singleton would give the dev provider a separate `sent` map per route.
  if (!gp.__senuOtpProvider) gp.__senuOtpProvider = selectOtpProvider(process.env);
  return gp.__senuOtpProvider;
}

/** Dev convenience: the code last sent to a phone, if the dev provider is in use. */
export function devPeekCode(phoneE164: string): string | undefined {
  const p = otpProvider();
  return p instanceof DevOtpProvider ? p.lastCodeFor(phoneE164) : undefined;
}

// --- In-memory fallback stores ------------------------------------------

// Next.js gives each API route its own module graph, so a plain module-level
// `Map` would NOT be shared between /api/otp/request and /api/otp/verify. Pin the
// dev state on `globalThis` so the no-DB fallback shares one store across routes.
// (Production always sets DATABASE_URL and never touches this path.)
interface MemState {
  otp: Map<string, OtpRecord>;
  otpRequests: Array<{ phoneHash: string; at: number }>;
  participants: Map<string, CreateParticipantInput>;
  phone: Set<string>;
  vpa: Set<string>;
  seq: number;
}
const g = globalThis as { __senuMemState?: MemState };
const mem: MemState = (g.__senuMemState ??= {
  otp: new Map(),
  otpRequests: [],
  participants: new Map(),
  phone: new Set(),
  vpa: new Set(),
  seq: 0,
});
const memOtp = mem.otp;
const memOtpRequests = mem.otpRequests;

function memOtpStore(): OtpStore {
  return {
    async putCode(r) {
      memOtp.set(r.phoneHash, { ...r });
    },
    async getCode(ph) {
      const r = memOtp.get(ph);
      return r ? { ...r } : null;
    },
    async incrementAttempts(ph) {
      const r = memOtp.get(ph);
      if (!r) return 0;
      r.attempts += 1;
      return r.attempts;
    },
    async deleteCode(ph) {
      memOtp.delete(ph);
    },
    async countRecentRequests(ph, since) {
      return memOtpRequests.filter(
        (x) => x.phoneHash === ph && x.at >= since.getTime(),
      ).length;
    },
    async recordRequest(ph, at) {
      memOtpRequests.push({ phoneHash: ph, at: at.getTime() });
    },
  };
}

function memOnboardStore(): OnboardStore {
  return {
    async createParticipantWithConsent(
      participant: CreateParticipantInput,
      _consent: Omit<CreateConsentInput, "participantId">,
    ) {
      if (mem.phone.has(participant.phoneHash)) {
        throw new DuplicateParticipantError("phone");
      }
      if (mem.vpa.has(participant.upiVpaHash)) {
        throw new DuplicateParticipantError("vpa");
      }
      mem.phone.add(participant.phoneHash);
      mem.vpa.add(participant.upiVpaHash);
      const id = `participant_${++mem.seq}`;
      mem.participants.set(id, participant);
      return { participantId: id };
    },
  };
}

// --- Public selectors ----------------------------------------------------

export function otpStore(): OtpStore {
  const d = db();
  return d ? createOtpStore(d) : memOtpStore();
}

export function onboardStore(): OnboardStore {
  const d = db();
  return d ? createOnboardStore(d) : memOnboardStore();
}
