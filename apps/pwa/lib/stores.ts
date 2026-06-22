import "server-only";
import { randomUUID } from "node:crypto";
import {
  DevOtpProvider,
  DuplicateParticipantError,
  RESERVATION_GRACE_MS,
  isExpired,
  type AlertRecheck,
  type AttemptStatusView,
  type CreateConsentInput,
  type CreateParticipantInput,
  type EarningEntry,
  type EarningsStore,
  type LiveAttempt,
  type NotificationStore,
  type OnboardStore,
  type OtpProvider,
  type OtpRecord,
  type OtpStore,
  type PayoutState,
  type PendingNotification,
  type StartTaskStudy,
  type TaskCard,
  type TaskListStore,
  type TaskStatusStore,
  type TaskStore,
  type NormalizedCompletion,
  type VerifyCompletionDeps,
  selectOtpProvider,
} from "@senu/core";
import {
  createDb,
  createNotificationStore,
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
  /** Discretionary effort-bonus in paise (0n = none). The demo study offers one
   * so the no-DB dev/CI path exercises the bonus-visibility UI. */
  bonusPaise: bigint;
  minTimeS: number;
  /** Budget cap (null = uncapped). The demo study is uncapped. */
  targetCompletions: number | null;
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
  /** The effort-bonus leg (dev simulator, build #7 parity). 0n ⇒ base-only. */
  bonusPaise: bigint;
  /** Bonus leg state: `created` (auto-released) / `held` (withheld) / null when none. */
  bonusState: PayoutState | null;
}
/** Build #8: in-memory alert opt-in state mirroring participants + consent. */
interface MemAlertState {
  /** The AES-256-GCM envelope, or null when not opted in / withdrawn. */
  alertPhoneE164Enc: string | null;
  acceptedAt: Date | null;
  withdrawnAt: Date | null;
  eighteenPlus: boolean;
}
/** Build #8: an in-memory notification outbox row. */
interface MemNotification {
  id: string;
  participantId: string;
  studyId: string;
  channel: string;
  template: string;
  state: "pending" | "sending" | "sent" | "failed" | "cancelled";
  attempts: number;
  lastError: string | null;
  sentAt: Date | null;
  /** When a drain claimed this row (build #8 P0). Null while `pending`. */
  claimedAt: Date | null;
  /** Fresh token per claim (build #8 P0): terminal marks must carry it. */
  claimToken: string | null;
}
interface MemState {
  otp: Map<string, OtpRecord>;
  otpRequests: Array<{ phoneHash: string; at: number }>;
  participants: Map<string, CreateParticipantInput>;
  /** Build #8: participantId → alert opt-in state (parallel to participants). */
  alerts: Map<string, MemAlertState>;
  /** Build #8: the notification outbox. */
  notifications: MemNotification[];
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
  alerts: new Map(),
  notifications: [],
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
      bonusPaise: 2000n,
      minTimeS: 60,
      targetCompletions: null,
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
    async getParticipantIdByPhoneHash(phoneHash: string) {
      for (const [id, p] of mem.participants) {
        if (p.phoneHash === phoneHash) return id;
      }
      return null;
    },

    async createParticipantWithConsent(
      participant: CreateParticipantInput,
      consent: Omit<CreateConsentInput, "participantId">,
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
      // Build #8: run the encryption closure now that the id exists (AAD binds to
      // it), mirroring the DB store. The mem store only ever sees the envelope.
      mem.alerts.set(id, {
        alertPhoneE164Enc: consent.encryptAlertPhone
          ? consent.encryptAlertPhone(id)
          : null,
        acceptedAt: consent.whatsappAlertsAcceptedAt,
        withdrawnAt: null,
        eighteenPlus: consent.eighteenPlus,
      });
      return { participantId: id };
    },

    async withdrawWhatsappAlerts({ participantId, withdrawnAt }) {
      const a = mem.alerts.get(participantId);
      if (a) {
        a.alertPhoneE164Enc = null;
        a.acceptedAt = null;
        a.withdrawnAt = withdrawnAt;
      }
      let cancelledPending = 0;
      for (const n of mem.notifications) {
        if (n.participantId === participantId && n.state === "pending") {
          n.state = "cancelled";
          cancelledPending += 1;
        }
      }
      return { cancelledPending };
    },
  };
}

/** Build #8: in-memory NotificationStore (dev/CI parity for fan-out + drain). */
function memNotificationStore(): NotificationStore {
  return {
    async selectAlertEligibleParticipants(_studyId: string) {
      const out: Array<{ participantId: string }> = [];
      for (const [id, a] of mem.alerts) {
        if (
          a.alertPhoneE164Enc !== null &&
          a.acceptedAt !== null &&
          a.withdrawnAt === null &&
          a.eighteenPlus
        ) {
          out.push({ participantId: id });
        }
      }
      return out;
    },
    async insertPendingNotification(input) {
      const exists = mem.notifications.some(
        (n) =>
          n.participantId === input.participantId &&
          n.studyId === input.studyId &&
          n.channel === input.channel,
      );
      if (exists) return { created: false };
      mem.notifications.push({
        id: `notif_${++mem.seq}`,
        participantId: input.participantId,
        studyId: input.studyId,
        channel: input.channel,
        template: input.template,
        state: "pending",
        attempts: 0,
        lastError: null,
        sentAt: null,
        claimedAt: null,
        claimToken: null,
      });
      return { created: true };
    },
    async claimNextPendingNotification(
      leaseMs,
    ): Promise<PendingNotification | null> {
      // Atomic claim (build #8 P0). JS is single-threaded, so find-and-flip is
      // already atomic — but mirror the DB semantics: claim a `pending` row OR a
      // `sending` row whose lease expired (crashed drain), flip to `sending`,
      // stamp claimedAt. Returns null when nothing is claimable.
      const cutoff = Date.now() - leaseMs;
      const n = mem.notifications.find(
        (x) =>
          x.state === "pending" ||
          (x.state === "sending" &&
            x.claimedAt !== null &&
            x.claimedAt.getTime() < cutoff),
      );
      if (!n) return null;
      const claimToken = randomUUID();
      n.state = "sending";
      n.claimedAt = new Date();
      n.claimToken = claimToken;
      return {
        id: n.id,
        participantId: n.participantId,
        studyId: n.studyId,
        channel: n.channel,
        template: n.template,
        claimToken,
      };
    },
    async getAlertRecheck(participantId): Promise<AlertRecheck | null> {
      const a = mem.alerts.get(participantId);
      if (!a) return null;
      return {
        hasActiveConsent: a.acceptedAt !== null && a.withdrawnAt === null,
        alertPhoneE164Enc: a.alertPhoneE164Enc,
        eighteenPlus: a.eighteenPlus,
      };
    },
    // Terminal marks are conditional on `sending` AND THIS claim's token (build #8
    // P0): they only land on the row this drain currently holds, so a `cancelled`
    // row is never resurrected and a reclaimed row is never clobbered.
    async markSent(id, claimToken) {
      const n = mem.notifications.find((x) => x.id === id);
      if (n && n.state === "sending" && n.claimToken === claimToken) {
        n.state = "sent";
        n.sentAt = new Date();
      }
    },
    async markFailed(id, claimToken, error) {
      const n = mem.notifications.find((x) => x.id === id);
      if (n && n.state === "sending" && n.claimToken === claimToken) {
        n.state = "failed";
        n.lastError = error;
        n.attempts += 1;
      }
    },
    async markCancelled(id, claimToken) {
      const n = mem.notifications.find((x) => x.id === id);
      if (n && n.state === "sending" && n.claimToken === claimToken)
        n.state = "cancelled";
    },
  };
}

type MemTaskStore = TaskStore & TaskStatusStore & TaskListStore & EarningsStore;

function memTaskStore(): MemTaskStore {
  return {
    async getStudyForStart(studyId): Promise<StartTaskStudy | null> {
      const s = mem.studies.find((x) => x.id === studyId);
      return s
        ? {
            id: s.id,
            taskUrl: s.taskUrl,
            targetCompletions: s.targetCompletions,
          }
        : null;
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
    async reserveAttempt(input) {
      // In-memory mirror of the DB reserveAttempt: the no-DB dev/CI path is
      // single-threaded so the count-and-insert is trivially atomic here.
      const graceCutoff = new Date(input.now.getTime() - RESERVATION_GRACE_MS);
      if (input.targetCompletions !== null) {
        // Same-participant reuse (mirror codex P1): return an existing live
        // (strict-now) attempt instead of burning a second slot.
        const existing = mem.attempts.find(
          (a) =>
            a.participantId === input.participantId &&
            a.studyId === input.studyId &&
            a.status === "issued" &&
            !isExpired(a.expiresAt, input.now),
        );
        if (existing) {
          return {
            ok: true,
            id: existing.id,
            token: existing.token,
            expiresAt: existing.expiresAt,
            reused: true,
          };
        }
        // Full when completed + live-issued >= target, where live-issued counts
        // attempts past the grace cutoff (so a just-expired, mid-completion
        // attempt still holds its slot — codex P0).
        const completedCount = mem.completions.filter(
          (c) => c.studyId === input.studyId,
        ).length;
        const liveIssuedCount = mem.attempts.filter(
          (a) =>
            a.studyId === input.studyId &&
            a.status === "issued" &&
            !isExpired(a.expiresAt, graceCutoff),
        ).length;
        if (completedCount + liveIssuedCount >= input.targetCompletions) {
          return { ok: false, reason: "study_full" };
        }
      }
      const id = `attempt_${++mem.seq}`;
      mem.attempts.push({
        id,
        participantId: input.participantId,
        studyId: input.studyId,
        token: input.token,
        arm: input.arm,
        status: "issued",
        expiresAt: input.expiresAt,
      });
      return {
        ok: true,
        id,
        token: input.token,
        expiresAt: input.expiresAt,
        reused: false,
      };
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
      // Match the reservation gate's grace cutoff so the feed's full flag agrees
      // with what reserveAttempt would do (codex P0 grace) — mirror the DB feed.
      const graceCutoff = new Date(Date.now() - RESERVATION_GRACE_MS);
      return mem.studies
        .filter((s) => !done.has(s.id))
        .map((s) => {
          let full = false;
          if (s.targetCompletions !== null) {
            const completed = mem.completions.filter(
              (c) => c.studyId === s.id,
            ).length;
            const live = mem.attempts.filter(
              (a) =>
                a.studyId === s.id &&
                a.status === "issued" &&
                !isExpired(a.expiresAt, graceCutoff),
            ).length;
            full = completed + live >= s.targetCompletions;
          }
          return {
            studyId: s.id,
            title: s.title,
            pricePaise: s.pricePaise,
            bonusPaise: s.bonusPaise,
            minTimeS: s.minTimeS,
            full,
          };
        });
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
          // Build #7: the bonus leg, surfaced when a completion carries one (the
          // dev simulator records it; the real bonus leg comes from the DB store).
          bonus:
            c.bonusPaise > 0n
              ? { amountPaise: c.bonusPaise, payoutState: c.bonusState ?? "created", utr: null }
              : null,
        }));
    },
  };
}

// --- Dev-only completion simulator (in-memory ONLY) ----------------------
//
// Stands in for the task-host backend's S2S completion webhook on the no-DB local
// path, so the participant loop (finish → checking → seal → earnings) closes on
// localhost without a console/DB/task backend. It runs the REAL `verifyCompletion`
// (genuine HMAC signature + every hard gate) against the in-memory store, then
// records an honest "on its way" (created) completion — never payout-green, since
// no real settlement happened. NEVER reachable with a DB attached or in prod: the
// dev route double-gates on (no DATABASE_URL) AND (NODE_ENV !== production), and
// these helpers assert the in-memory invariant defensively.

/** The demo study's completion-HMAC secret (matches db:seed's SPLIT_THE_LOOT_HMAC). */
export function splitTheLootHmacSecret(): string {
  return process.env.SPLIT_THE_LOOT_HMAC ?? "dev-split-the-loot-hmac";
}

/** Defense in depth: the simulator must only ever touch the in-memory store. */
function assertDevInMemory(): void {
  if (process.env.DATABASE_URL) {
    throw new Error(
      "dev completion simulator is in-memory only — a DATABASE_URL is set; use the real S2S /api/complete authority",
    );
  }
}

/** A `VerifyCompletionDeps` over the in-memory store, so the REAL verifier runs. */
export function devVerifyDeps(): VerifyCompletionDeps {
  assertDevInMemory();
  return {
    async getStudyById(studyId) {
      const s = mem.studies.find((x) => x.id === studyId);
      if (!s) return null;
      // The demo study is a Mode-A experiment (the task declares its arm at
      // completion). The arm set is a dev placeholder — the real values come from
      // the seeded study config; only the simulator and its signed body share these.
      return {
        id: s.id,
        mode: "experiment",
        armField: "arm",
        armValues: ["A", "B"],
        minTimeS: s.minTimeS,
        hmacSecret: splitTheLootHmacSecret(),
        pricePaise: s.pricePaise,
        bonusPaise: s.bonusPaise,
      };
    },
    async getAttemptByToken(token) {
      const a = mem.attempts.find((x) => x.token === token);
      return a
        ? {
            id: a.id,
            participantId: a.participantId,
            studyId: a.studyId,
            token: a.token,
            arm: a.arm,
            status: a.status,
            expiresAt: a.expiresAt,
          }
        : null;
    },
    async getCompletionByAttemptId(attemptId) {
      const c = mem.completions.find((x) => x.attemptId === attemptId);
      return c ? { id: c.id, attemptId: c.attemptId, token: "" } : null;
    },
    async hasCompletionForParticipantStudy(participantId, studyId) {
      return mem.completions.some(
        (c) => c.participantId === participantId && c.studyId === studyId,
      );
    },
    // Single-completion local demo: no cross-attempt device/phone/vpa history.
    async getParticipantHashes() {
      return null;
    },
    async isDeviceSeen() {
      return false;
    },
    async isPhoneSeen() {
      return false;
    },
    async isVpaSeen() {
      return false;
    },
  };
}

/** Find the caller's own live (issued, unexpired) attempt for a token. */
export function devFindLiveAttempt(
  token: string,
  participantId: string,
  now: Date = new Date(),
): { id: string; token: string; studyId: string } | null {
  assertDevInMemory();
  const a = mem.attempts.find(
    (x) =>
      x.token === token &&
      x.participantId === participantId &&
      x.status === "issued" &&
      !isExpired(x.expiresAt, now),
  );
  return a ? { id: a.id, token: a.token, studyId: a.studyId } : null;
}

/** Record the verified simulated completion: mark the attempt done + add an
 *  honest (created / on-its-way) passbook entry the status + earnings read. */
export class DuplicateSimulatedCompletionError extends Error {
  constructor() {
    super("duplicate_completion");
    this.name = "DuplicateSimulatedCompletionError";
  }
}

export function devRecordSimulatedCompletion(
  normalized: NormalizedCompletion,
  opts: { bonusReleased: boolean },
): { amountPaise: bigint; bonusPaise: bigint; bonusReleased: boolean } {
  assertDevInMemory();
  // Re-check the one-per-task invariant at the write point (this guard + the
  // mutations below run as ONE synchronous block, so two concurrent dev POSTs
  // that both cleared the async verifyCompletion still can't both record — the
  // second sees the first's row/now-completed attempt and is rejected).
  const attempt = mem.attempts.find((x) => x.id === normalized.attemptId);
  const duplicate = mem.completions.some(
    (c) =>
      c.attemptId === normalized.attemptId ||
      (c.participantId === normalized.participantId &&
        c.studyId === normalized.studyId),
  );
  if (!attempt || attempt.status !== "issued" || duplicate) {
    throw new DuplicateSimulatedCompletionError();
  }
  attempt.status = "completed";
  const basePaise = normalized.basePaise ?? 0n;
  const bonusPaise = normalized.bonusPaise ?? 0n;
  mem.completions.push({
    id: `completion_${++mem.seq}`,
    attemptId: normalized.attemptId,
    participantId: normalized.participantId,
    studyId: normalized.studyId,
    amountPaise: basePaise,
    payoutState: "created", // honest: released, on its way — never `paid` (no real settle)
    utr: null,
    verifiedAt: new Date(),
    bonusPaise,
    bonusState:
      bonusPaise > 0n ? (opts.bonusReleased ? "created" : "held") : null,
  });
  return { amountPaise: basePaise, bonusPaise, bonusReleased: opts.bonusReleased };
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

/** Build #8: the notification outbox store (DB-backed or in-memory dev parity). */
export function notificationStore(): NotificationStore {
  const d = db();
  return d ? createNotificationStore(d) : memNotificationStore();
}
