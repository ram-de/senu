import "server-only";
import {
  DevOtpProvider,
  DuplicateParticipantError,
  isExpired,
  type AttemptStatusView,
  type CreateConsentInput,
  type CreateParticipantInput,
  type EarningEntry,
  type EarningsStore,
  type LiveAttempt,
  type OnboardStore,
  type OtpProvider,
  type OtpRecord,
  type OtpStore,
  type StartTaskStudy,
  type TaskCard,
  type TaskListStore,
  type TaskStatusStore,
  type TaskStore,
  selectOtpProvider,
} from "@senu/core";
import {
  createDb,
  createOnboardStore,
  createOtpStore,
  createTaskStore,
} from "@senu/db";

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
interface MemStudy {
  id: string;
  title: string;
  taskUrl: string;
  pricePaise: bigint;
  minTimeS: number;
}
interface MemAttempt {
  id: string;
  participantId: string;
  studyId: string;
  token: string;
  arm: string | null;
  status: "issued" | "completed" | "rejected" | "expired";
  expiresAt: Date;
}
interface MemCompletion {
  id: string;
  attemptId: string;
  participantId: string;
  studyId: string;
  amountPaise: bigint;
  payoutState: AttemptStatusView["payoutState"];
  utr: string | null;
  verifiedAt: Date;
}
interface MemState {
  otp: Map<string, OtpRecord>;
  otpRequests: Array<{ phoneHash: string; at: number }>;
  participants: Map<string, CreateParticipantInput>;
  phone: Set<string>;
  vpa: Set<string>;
  studies: MemStudy[];
  attempts: MemAttempt[];
  completions: MemCompletion[];
  seq: number;
}
const g = globalThis as { __senuMemState?: MemState };
const mem: MemState = (g.__senuMemState ??= {
  otp: new Map(),
  otpRequests: [],
  participants: new Map(),
  phone: new Set(),
  vpa: new Set(),
  // One demo study so the no-DB dev/CI smoke path can exercise the play loop. In
  // production DATABASE_URL is set and the seeded "Split the Loot" row is used.
  studies: [
    {
      id: "study_split_the_loot",
      title: "Split the Loot",
      taskUrl: "https://decisionlab.click/split-the-loot",
      pricePaise: 5000n,
      minTimeS: 60,
    },
  ],
  attempts: [],
  completions: [],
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

type MemTaskStore = TaskStore & TaskStatusStore & TaskListStore & EarningsStore;

function memTaskStore(): MemTaskStore {
  return {
    async getStudyForStart(studyId): Promise<StartTaskStudy | null> {
      const s = mem.studies.find((x) => x.id === studyId);
      return s ? { id: s.id, taskUrl: s.taskUrl } : null;
    },
    async hasCompletedStudy(participantId, studyId): Promise<boolean> {
      return mem.completions.some(
        (c) => c.participantId === participantId && c.studyId === studyId,
      );
    },
    async getLiveAttempt(
      participantId,
      studyId,
      now,
    ): Promise<LiveAttempt | null> {
      const live = mem.attempts.find(
        (a) =>
          a.participantId === participantId &&
          a.studyId === studyId &&
          a.status === "issued" &&
          !isExpired(a.expiresAt, now),
      );
      return live
        ? { id: live.id, token: live.token, expiresAt: live.expiresAt }
        : null;
    },
    async createAttempt(input): Promise<{ id: string }> {
      const id = `attempt_${++mem.seq}`;
      mem.attempts.push({ id, status: "issued", ...input });
      return { id };
    },
    async getAttemptStatus(
      token,
      participantId,
    ): Promise<AttemptStatusView | null> {
      // Scope to the session participant (codex P1 IDOR) — mirror the DB store.
      const a = mem.attempts.find(
        (x) => x.token === token && x.participantId === participantId,
      );
      if (!a) return null;
      const c = mem.completions.find((x) => x.attemptId === a.id);
      return {
        attemptStatus: a.status,
        completed: Boolean(c),
        amountPaise: c?.amountPaise ?? null,
        payoutState: c?.payoutState ?? null,
      };
    },
    async listAvailableStudies(participantId): Promise<TaskCard[]> {
      const done = new Set(
        mem.completions
          .filter((c) => c.participantId === participantId)
          .map((c) => c.studyId),
      );
      return mem.studies
        .filter((s) => !done.has(s.id))
        .map((s) => ({
          studyId: s.id,
          title: s.title,
          pricePaise: s.pricePaise,
          minTimeS: s.minTimeS,
        }));
    },
    async listEarnings(participantId): Promise<EarningEntry[]> {
      return mem.completions
        .filter((c) => c.participantId === participantId)
        .sort((a, b) => b.verifiedAt.getTime() - a.verifiedAt.getTime())
        .map((c) => ({
          completionId: c.id,
          studyTitle:
            mem.studies.find((s) => s.id === c.studyId)?.title ?? "Task",
          amountPaise: c.amountPaise,
          verifiedAt: c.verifiedAt,
          payoutState: c.payoutState,
          utr: c.utr,
        }));
    },
  };
}

// --- Public selectors ----------------------------------------------------

export function otpStore(): OtpStore {
  const d = db();
  return d ? createOtpStore(d) : memOtpStore();
}

export function taskStore(): MemTaskStore {
  const d = db();
  return d ? createTaskStore(d) : memTaskStore();
}

export function onboardStore(): OnboardStore {
  const d = db();
  return d ? createOnboardStore(d) : memOnboardStore();
}
