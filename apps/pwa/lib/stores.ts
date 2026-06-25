import "server-only";
import { randomUUID } from "node:crypto";
import {
  DevOtpProvider,
  DuplicateParticipantError,
  RESERVATION_GRACE_MS,
  decideAdmission,
  isExpired,
  applyCompletion,
  verifyCompletion,
  shouldAutoReleaseBonus,
  recordCompletionQualitySignals,
  signPayload,
  checksumPayload,
  InMemoryQueue,
  assignArm,
  armSeed,
  buildCompletionBody,
  buildDefaultGuessThePriceSpec,
  buildGuessThePricePayload,
  trialParamsForArm,
  GUESS_THE_PRICE_PERSONA_ALLOW,
  GUESS_THE_PRICE_COMPREHENSION,
  // Counter-Intuition Battery runtime (epic #98, build B/3) — the MULTI-item path.
  assignBatteryItemArm,
  resolveBatteryViews,
  buildBatteryPayload,
  buildDefaultBatterySpec,
  batteryItemOutcome,
  batteryItemAllowedValues,
  BATTERY_TOP_LEVEL_ARM,
  BATTERY_ARM_VALUES,
  COUNTER_INTUITION_BATTERY_PERSONA_ALLOW,
  COUNTER_INTUITION_BATTERY_COMPREHENSION,
  // Beat the Clock runtime (epic #112) — the single-session timed-deal path.
  assignBeatTheClockArm,
  beatTheClockSessionView,
  buildBeatTheClockPayload,
  buildDefaultBeatTheClockSpec,
  computeBeatTheClockPayout,
  getGameTemplate,
  BEAT_THE_CLOCK_PERSONA_ALLOW,
  BEAT_THE_CLOCK_COMPREHENSION,
  type BeatTheClockSpec,
  type BeatTheClockPersona,
  type BeatTheClockSessionView,
  type BtcDeal,
  type BatteryArm,
  type BatteryItemResult,
  type BatteryItemView,
  type BatteryPersona,
  type BatteryStudySpec,
  type StudyArm,
  type StudySpec,
  type GuessThePricePersona,
  type TrialParams,
  type AdmissionConfig,
  type ApplyCompletionDeps,
  type LedgerAccountIds,
  type AdmissionDecisionResult,
  type AdmissionStore,
  type AlertRecheck,
  type AttemptStatusView,
  type CreateAdmittedInput,
  type CreateConsentInput,
  type CreateParticipantInput,
  type EarningEntry,
  type EarningsStore,
  type ExistingAdmission,
  type FinalizeUpiInput,
  type FinalizeUpiOutcome,
  type LiveAttempt,
  type NotificationStore,
  type OnboardStore,
  type OtpProvider,
  type OtpRecord,
  type OtpStore,
  type PayoutState,
  type PendingNotification,
  type QualityObservation,
  type QualityProfile,
  type QualityStore,
  type StudyTargetingSpec,
  type RecordCompletionQualityDeps,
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
  createAdmissionStore,
  createCompletionRepo,
  createDb,
  createNotificationStore,
  createOnboardStore,
  createOtpStore,
  createProfileStore,
  createQualityStore,
  createStudySpecRepo,
  createTaskStore,
  createVerifyDeps,
} from "@senu/db";

/**
 * The Study-Studio "Guess the Price" study id (epic #87, build 3/5). The native
 * spec-driven runtime renders this study; PR 5/5 will replace the hardcoded id +
 * fixture spec with a real `study_specs`-table lookup keyed by the launched study.
 */
export const GUESS_THE_PRICE_STUDY_ID = "study_guess_the_price";

/**
 * The Counter-Intuition Battery fixture study id (epic #98, build B/3). The
 * battery runtime renders this study on the no-DB dev/CI path; PR C wires the
 * DB-backed studio launch (a real `study_specs`-resolved battery spec keyed by a
 * UUID). The fixture exists so the multi-item runtime is exercisable now.
 */
export const COUNTER_INTUITION_BATTERY_STUDY_ID =
  "study_counter_intuition_battery";

/** The battery `GameTemplate` id the battery runtime understands. A DB-backed
 * study is renderable by the battery runtime ONLY when its current spec
 * instantiates this template. */
const COUNTER_INTUITION_BATTERY_TEMPLATE_ID = "counter_intuition_battery.v2";

/**
 * The Beat the Clock fixture study id (epic #112). The timed-deal runtime renders
 * this study on the no-DB dev/CI path; the DB-backed studio launch (#115) will wire
 * a real `study_specs`-resolved Beat-the-Clock spec keyed by a UUID. The fixture
 * exists so the single-session runtime is exercisable now.
 */
export const BEAT_THE_CLOCK_STUDY_ID = "study_beat_the_clock";

/** The Beat the Clock `GameTemplate` id the runtime understands. A DB-backed study
 * is renderable by this runtime ONLY when its current spec instantiates this
 * template. */
const BEAT_THE_CLOCK_TEMPLATE_ID = "beat_the_clock.v1";

/**
 * The ABSOLUTE launch URL of the native Guess-the-Price runtime. The shared
 * `buildLaunchUrl` (startTask) does `new URL(taskUrl)`, which THROWS on a relative
 * path — so the first-party game's task URL must be absolute. The PWA's public
 * origin is read from `SENU_PWA_BASE_URL` (set in prod), defaulting to localhost
 * for the no-DB dev/CI path. The runner appends `?participant_id=TOKEN` to this.
 */
function guessThePriceTaskUrl(): string {
  const base = process.env.SENU_PWA_BASE_URL ?? "http://localhost:3000";
  return new URL(`/game/${GUESS_THE_PRICE_STUDY_ID}`, base).toString();
}

/** The ABSOLUTE launch URL of the native Counter-Intuition Battery runtime (the
 * same `/game/<studyId>` entry the GTP runtime uses — branched server-side by
 * template). Absolute so the shared `buildLaunchUrl` (`new URL(...)`) can parse it. */
function counterIntuitionBatteryTaskUrl(): string {
  const base = process.env.SENU_PWA_BASE_URL ?? "http://localhost:3000";
  return new URL(`/game/${COUNTER_INTUITION_BATTERY_STUDY_ID}`, base).toString();
}

/** The ABSOLUTE launch URL of the native Beat the Clock runtime (the same
 * `/game/<studyId>` entry the other native runtimes use — branched server-side by
 * template). Absolute so the shared `buildLaunchUrl` (`new URL(...)`) can parse it. */
function beatTheClockTaskUrl(): string {
  const base = process.env.SENU_PWA_BASE_URL ?? "http://localhost:3000";
  return new URL(`/game/${BEAT_THE_CLOCK_STUDY_ID}`, base).toString();
}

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
  // Duck-type on `lastCodeFor` rather than `instanceof DevOtpProvider`: under
  // `next dev`, HMR recompiles this module and recreates the `DevOtpProvider`
  // class object, but the provider singleton is pinned on `globalThis` and stays
  // an instance of the PRE-recompile class — so `instanceof` the freshly-compiled
  // class is false after the first recompile. The symptom was the dev code
  // appearing on the first OTP request after boot, then silently vanishing. Only
  // the dev provider exposes `lastCodeFor`; the WhatsApp prod provider has no such
  // method, so this remains prod-safe (and the API route also gates on NODE_ENV).
  const p = otpProvider() as Partial<DevOtpProvider>;
  return typeof p.lastCodeFor === "function"
    ? p.lastCodeFor(phoneE164)
    : undefined;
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
  /** Operator lock (null = open). The demo study is open. Mirrors the DB gate. */
  lockedAt: Date | null;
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
/** Issue #42: in-memory admission state for a participant (parallel to the map). */
interface MemAdmission {
  status: "admitted" | "waitlisted";
  /** True once the participant supplied a UPI (finished onboarding). */
  hasUpi: boolean;
  /** Signup time — the FIFO waitlist key. */
  createdAt: Date;
}
interface MemState {
  otp: Map<string, OtpRecord>;
  otpRequests: Array<{ phoneHash: string; at: number }>;
  participants: Map<string, CreateParticipantInput>;
  /** Build #8: participantId → alert opt-in state (parallel to participants). */
  alerts: Map<string, MemAlertState>;
  /** Issue #42: participantId → admission state (parallel to participants). */
  admissions: Map<string, MemAdmission>;
  /**
   * participantId → REAL signup wall-clock (parallel to participants). This is
   * the member-since the profile surfaces. It is deliberately SEPARATE from the
   * admission `createdAt`, which in memory is the synthetic FIFO ordering clock
   * (`new Date(++admissionClock)`, ~epoch) and must never be shown as a date.
   */
  participantSince: Map<string, Date>;
  /** Issue #42: the live operator settings (cap + auto-admit). */
  settings: { participantCap: number; autoAdmitEnabled: boolean };
  /**
   * Issue #42 FIFO parity: a strictly-increasing stamp assigned to each admission
   * insert IN ORDER, mirroring the DB store's `clock_timestamp()` evaluated under
   * the settings lock. Independent of any test-supplied `now`, so back-to-back
   * inserts can never collide on createdAt and the waitlist lists in signup order.
   */
  admissionClock: number;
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
  admissions: new Map(),
  participantSince: new Map(),
  settings: { participantCap: 200, autoAdmitEnabled: false },
  admissionClock: 0,
  notifications: [],
  phone: new Set(),
  vpa: new Set(),
  // Demo studies so the no-DB dev/CI smoke path can exercise the play loop. In
  // production DATABASE_URL is set and the seeded rows are used. The second study
  // is the Study-Studio "Guess the Price" native runtime (epic #87, build 3/5):
  // a first-party spec-driven game, NOT an external iframe task.
  studies: [
    {
      id: "study_split_the_loot",
      title: "Split the Loot",
      taskUrl: "https://decisionlab.click/split-the-loot",
      pricePaise: 5000n,
      bonusPaise: 2000n,
      minTimeS: 60,
      targetCompletions: null,
      lockedAt: null,
    },
    {
      id: GUESS_THE_PRICE_STUDY_ID,
      title: "Guess the Price",
      // First-party native runtime: the "task URL" is the in-app game route (an
      // ABSOLUTE URL so the shared buildLaunchUrl can parse it), not a third-party
      // host. The launch flow reuses the same `?participant_id=TOKEN` entry path.
      taskUrl: guessThePriceTaskUrl(),
      pricePaise: 4000n,
      bonusPaise: 1000n,
      minTimeS: 20,
      targetCompletions: null,
      lockedAt: null,
    },
    {
      // The Counter-Intuition Battery native runtime (epic #98, build B/3): a
      // first-party multi-item battery game (6 independent mini-A/Bs). Same
      // `/game/<studyId>` entry; branched to the battery runtime server-side.
      id: COUNTER_INTUITION_BATTERY_STUDY_ID,
      title: "Counter-Intuition Battery",
      taskUrl: counterIntuitionBatteryTaskUrl(),
      pricePaise: 4000n,
      bonusPaise: 1000n,
      // Six quick choices + a persona block — a slightly higher floor than GTP.
      minTimeS: 30,
      targetCompletions: null,
      lockedAt: null,
    },
    {
      // The Beat the Clock native runtime (epic #112): a first-party single-session
      // timed-deal game. Same `/game/<studyId>` entry; branched to the timed-deal
      // runtime server-side by template.
      id: BEAT_THE_CLOCK_STUDY_ID,
      title: "Beat the Clock",
      taskUrl: beatTheClockTaskUrl(),
      // #129 — Beat the Clock has a CHOICE-LINKED variable payout: `pricePaise` is the
      // GUARANTEED FLOOR (= the spec's payoutBounds.minPaise, ₹20) the server auto-
      // releases, and the upside up to the ₹60 cap is the variable part the card /
      // wrapper / intro surface. No separate fixed effort-bonus (the upside IS the
      // variable payout), so bonusPaise is 0 — the dev fixture now matches the
      // server's ₹20–₹60 bounds rather than advertising a flat ₹40 (+₹10 bonus).
      pricePaise: 2000n,
      bonusPaise: 0n,
      // A 5-minute timed session + a persona block — a higher floor than GTP.
      minTimeS: 45,
      targetCompletions: null,
      lockedAt: null,
    },
  ],
  attempts: [],
  completions: [],
  seq: 0,
});
// Backfill fields added after a process first pinned `mem` on globalThis: under
// Next dev HMR (or any long-lived dev/test process) the `??=` above is skipped,
// so a mem object created before `participantSince` existed would lack it and the
// set()/read below would throw. Initialize it if missing.
mem.participantSince ??= new Map();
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
      mem.participantSince.set(id, new Date());
      // Issue #42: the legacy single-shot onboard creates a fully-admitted, UPI'd
      // participant (the new split flow uses admission + finalizeUpi instead).
      mem.admissions.set(id, {
        status: "admitted",
        hasUpi: true,
        createdAt: new Date(),
      });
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

    async finalizeUpi(input: FinalizeUpiInput): Promise<FinalizeUpiOutcome> {
      // Issue #42: set the VPA + alert envelope + consent on an existing admitted
      // participant. Mirror the DB store's boundary invariant: enforce admitted +
      // idempotency BEFORE touching the VPA set.
      const adm = mem.admissions.get(input.participantId);
      // Not admitted (e.g. waitlisted) or unknown → refuse, no write.
      if (!adm || adm.status !== "admitted") {
        return { outcome: "not_admitted" };
      }
      // Already finalized → idempotent no-op (not a misleading VPA conflict).
      if (adm.hasUpi) {
        return { outcome: "already_finalized" };
      }
      const upiHashKey = input.upiVpaHash;
      if (mem.vpa.has(upiHashKey)) {
        throw new DuplicateParticipantError("vpa");
      }
      mem.vpa.add(upiHashKey);
      adm.hasUpi = true;
      // Run the encryption closure now that the id exists (mirror the DB store).
      const a = mem.alerts.get(input.participantId);
      const enc = input.encryptAlertPhone
        ? input.encryptAlertPhone(input.participantId)
        : null;
      if (a) {
        if (enc) a.alertPhoneE164Enc = enc;
        a.acceptedAt = input.whatsappAlertsAcceptedAt;
        a.eighteenPlus = input.eighteenPlus;
      } else {
        mem.alerts.set(input.participantId, {
          alertPhoneE164Enc: enc,
          acceptedAt: input.whatsappAlertsAcceptedAt,
          withdrawnAt: null,
          eighteenPlus: input.eighteenPlus,
        });
      }
      return { outcome: "finalized" };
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

/** Issue #42: in-memory AdmissionStore (dev/CI parity for the admit/waitlist gate). */
function memAdmissionStore(): AdmissionStore {
  return {
    async getAdmissionConfig(): Promise<AdmissionConfig> {
      return {
        cap: mem.settings.participantCap,
        autoAdmit: mem.settings.autoAdmitEnabled,
      };
    },
    async getAdmissionByPhoneHash(
      phoneHash: string,
    ): Promise<ExistingAdmission | null> {
      for (const [id, p] of mem.participants) {
        if (p.phoneHash !== phoneHash) continue;
        const adm = mem.admissions.get(id);
        if (!adm) return null;
        let waitlistPosition: number | null = null;
        if (adm.status === "waitlisted") {
          let earlier = 0;
          for (const [, other] of mem.admissions) {
            if (other.status === "waitlisted" && other.createdAt < adm.createdAt) {
              earlier += 1;
            }
          }
          waitlistPosition = earlier + 1;
        }
        return {
          participantId: id,
          status: adm.status,
          hasUpi: adm.hasUpi,
          waitlistPosition,
        };
      }
      return null;
    },
    async createWithAdmissionDecision(
      input: CreateAdmittedInput,
      now: Date,
    ): Promise<AdmissionDecisionResult> {
      // Single-threaded dev path → the count-and-insert is trivially atomic.
      if (mem.phone.has(input.phoneHash)) {
        throw new DuplicateParticipantError("phone");
      }
      let admittedCount = 0;
      for (const [, a] of mem.admissions) {
        if (a.status === "admitted") admittedCount += 1;
      }
      const status = decideAdmission(admittedCount, {
        cap: mem.settings.participantCap,
        autoAdmit: mem.settings.autoAdmitEnabled,
      });
      mem.phone.add(input.phoneHash);
      const id = `participant_${++mem.seq}`;
      mem.participants.set(id, {
        phoneHash: input.phoneHash,
        upiVpaHash: "",
        college: input.college,
        collegeType: input.collegeType,
        year: input.year,
        city: input.city,
        lang: input.lang,
      });
      mem.participantSince.set(id, new Date());
      // FIFO parity: stamp createdAt from a strictly-increasing per-insert clock
      // (mirrors clock_timestamp() under the DB settings lock), so serialized
      // inserts are monotonic regardless of the supplied `now`.
      const createdAt = new Date(++mem.admissionClock);
      mem.admissions.set(id, { status, hasUpi: false, createdAt });
      let waitlistPosition: number | null = null;
      if (status === "waitlisted") {
        let earlier = 0;
        for (const [otherId, a] of mem.admissions) {
          if (otherId === id) continue;
          if (a.status === "waitlisted" && a.createdAt < createdAt) earlier += 1;
        }
        waitlistPosition = earlier + 1;
      }
      return { participantId: id, status, waitlistPosition };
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
            lockedAt: s.lockedAt,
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
      // Mirror the DB store's single lock-read: the task URL AND the cap come
      // from the study AS IT IS NOW (trivially current on this single-threaded
      // path), NOT from the caller's pre-lock `input.targetCompletions` hint.
      const study = mem.studies.find((x) => x.id === input.studyId);
      // Mirror the DB store's locked-read miss: a study deleted between the
      // pre-read and here yields a typed `study_not_found`, NOT a fabricated
      // attempt with an empty taskUrl (which would mint a dead launch URL).
      if (!study) return { ok: false, reason: "study_not_found" as const };
      const studyTaskUrl = study.taskUrl;
      const target = study.targetCompletions ?? null;
      if (target !== null) {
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
            taskUrl: studyTaskUrl,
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
        if (completedCount + liveIssuedCount >= target) {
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
        taskUrl: studyTaskUrl,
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
        // Hide operator-locked studies from the feed (mirror the DB gate).
        .filter((s) => s.lockedAt === null && !done.has(s.id))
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
          // #129 — surface the variable-payout RANGE for the BTC fixture on the no-DB
          // path too, so the local/dev card + wrapper match the game intro / server
          // bounds (₹20–₹60) instead of reading as a flat floor. Mirrors the DB store:
          // only attach the range when the spec's floor equals the study's guaranteed
          // floor (pricePaise), so we never advertise a number the server won't pay.
          let variable: { minPaise: number; maxPaise: number } | undefined;
          if (s.id === BEAT_THE_CLOCK_STUDY_ID) {
            const { minPaise, maxPaise } =
              buildDefaultBeatTheClockSpec().payoutBounds;
            if (minPaise === Number(s.pricePaise) && maxPaise > minPaise) {
              variable = { minPaise, maxPaise };
            }
          }
          return {
            studyId: s.id,
            title: s.title,
            pricePaise: s.pricePaise,
            bonusPaise: s.bonusPaise,
            ...(variable
              ? {
                  rewardMinPaise: BigInt(variable.minPaise),
                  rewardMaxPaise: BigInt(variable.maxPaise),
                }
              : {}),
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

/**
 * The env-var NAME the Guess-the-Price study's HMAC secret is resolved under
 * (`study.hmacSecretRef`, build 5/5). The runtime NEVER stores the secret value —
 * only this REF — and resolves it from the process environment SERVER-SIDE at sign
 * time. The browser never sees the ref or the secret.
 */
export const GUESS_THE_PRICE_HMAC_SECRET_REF = "GUESS_THE_PRICE_HMAC";

/**
 * Resolve the Guess-the-Price study's completion-HMAC secret from the env var
 * named by `GUESS_THE_PRICE_HMAC_SECRET_REF`. Falls back to a stable per-ref dev
 * secret so the loop closes locally without configured secrets (the same resolver
 * shape `devCompleteWithDb` uses). SERVER-ONLY: `stores.ts` is `server-only`, so
 * this can never be bundled into the client.
 */
export function guessThePriceHmacSecret(): string {
  return (
    process.env[GUESS_THE_PRICE_HMAC_SECRET_REF] ??
    `senu-dev-secret::${GUESS_THE_PRICE_HMAC_SECRET_REF}`
  );
}

/**
 * The env-var NAME the Counter-Intuition Battery study's HMAC secret is resolved
 * under (`study.hmacSecretRef`, PR C). The runtime NEVER stores the secret value —
 * only this REF — and resolves it server-side at sign time. The browser never sees
 * the ref or the secret. Mirrors `GUESS_THE_PRICE_HMAC_SECRET_REF`.
 */
export const COUNTER_INTUITION_BATTERY_HMAC_SECRET_REF =
  "COUNTER_INTUITION_BATTERY_HMAC";

/** Resolve the battery study's completion-HMAC secret from the env var named by
 * `COUNTER_INTUITION_BATTERY_HMAC_SECRET_REF`, falling back to a stable per-ref dev
 * secret so the loop closes locally without a configured secret (sign + verify use
 * the SAME resolver, so the signature is always valid). SERVER-ONLY. */
export function counterIntuitionBatteryHmacSecret(): string {
  return (
    process.env[COUNTER_INTUITION_BATTERY_HMAC_SECRET_REF] ??
    `senu-dev-secret::${COUNTER_INTUITION_BATTERY_HMAC_SECRET_REF}`
  );
}

/**
 * The env-var NAME the Beat the Clock study's HMAC secret is resolved under
 * (`study.hmacSecretRef`, epic #112). The runtime NEVER stores the secret value —
 * only this REF — and resolves it server-side at sign time. The browser never sees
 * the ref or the secret. Mirrors the GTP/battery secret refs.
 */
export const BEAT_THE_CLOCK_HMAC_SECRET_REF = "BEAT_THE_CLOCK_HMAC";

/** Resolve the Beat the Clock study's completion-HMAC secret from the env var named
 * by `BEAT_THE_CLOCK_HMAC_SECRET_REF`, falling back to a stable per-ref dev secret
 * so the loop closes locally without a configured secret (sign + verify use the SAME
 * resolver, so the signature is always valid). SERVER-ONLY. */
export function beatTheClockHmacSecret(): string {
  return (
    process.env[BEAT_THE_CLOCK_HMAC_SECRET_REF] ??
    `senu-dev-secret::${BEAT_THE_CLOCK_HMAC_SECRET_REF}`
  );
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
      // A Mode-A experiment (the runtime declares its arm at completion). The arm
      // set is per-study: the Guess-the-Price native runtime assigns server-side
      // from the spec's role-named arms (calm/urgent); the legacy demo carries the
      // placeholder A/B set. Only the runner and its signed body share these.
      const isGtp = s.id === GUESS_THE_PRICE_STUDY_ID;
      const isBattery = s.id === COUNTER_INTUITION_BATTERY_STUDY_ID;
      const isBtc = s.id === BEAT_THE_CLOCK_STUDY_ID;
      // The battery is a MULTI-item study: there is no headline arm, so the
      // completion is signed under the constant `battery` top-level arm
      // (`BATTERY_ARM_VALUES`); the per-item arms live in the payload. The battery
      // resolves its own HMAC secret (never the GTP/Split-the-Loot secret). Beat the
      // Clock declares its role-named arms (control/treatment) and its own secret.
      const armValues = isBattery
        ? [...BATTERY_ARM_VALUES]
        : isGtp
          ? ["calm", "urgent"]
          : isBtc
            ? ["control", "treatment"]
            : ["A", "B"];
      const hmacSecret = isBattery
        ? counterIntuitionBatteryHmacSecret()
        : isGtp
          ? guessThePriceHmacSecret()
          : isBtc
            ? beatTheClockHmacSecret()
            : splitTheLootHmacSecret();
      return {
        id: s.id,
        mode: "experiment",
        armField: "arm",
        armValues,
        minTimeS: s.minTimeS,
        hmacSecret,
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
    // Single-completion local demo: no prior distribution ⇒ pre-warmup ⇒ never
    // borderline (#45). The bonus auto-releases as before in dev.
    async getStudyResponseTimeStats() {
      return { count: 0, mean: 0, stddev: 0 };
    },
    // #121: the no-DB fixture path is single-attempt (repeats off), so there is never
    // a prior completion to anchor a sticky arm to — null disables the check.
    async getPriorArmForParticipantStudy() {
      return null;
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
): {
  completionId: string;
  amountPaise: bigint;
  bonusPaise: bigint;
  bonusReleased: boolean;
} {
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
  const completionId = `completion_${++mem.seq}`;
  mem.completions.push({
    id: completionId,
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
  return {
    completionId,
    amountPaise: basePaise,
    bonusPaise,
    bonusReleased: opts.bonusReleased,
  };
}

/**
 * #46 dev parity: a process-wide in-memory `QualityStore` + the response-time-stats
 * fn, so the dev completion simulator emits quality observations just like the real
 * S2S authority. In-memory only (the simulator is double-gated to no-DB dev). The
 * store is a singleton on `globalThis` so observations persist across requests in a
 * single `next dev` process. Mirrors the Drizzle store's seam exactly.
 */
const gq = globalThis as { __senuDevQualityStore?: QualityStore };

function memQualityStore(): QualityStore {
  const profiles: QualityProfile[] = [];
  const observations: QualityObservation[] = [];
  const specs: StudyTargetingSpec[] = [];
  let obsSeq = 0;
  let specSeq = 0;
  const store: QualityStore = {
    // Single-threaded in-memory fake: no real tx, no real lock (#46).
    async transaction(fn) {
      return fn(store);
    },
    async lockProfile() {},
    async getProfile(participantId, dimension) {
      return (
        profiles.find(
          (p) => p.participantId === participantId && p.dimension === dimension,
        ) ?? null
      );
    },
    async listProfiles(participantId) {
      return profiles
        .filter((p) => p.participantId === participantId)
        .sort((a, b) => a.dimension.localeCompare(b.dimension));
    },
    async upsertProfile(input) {
      const next: QualityProfile = {
        participantId: input.participantId,
        dimension: input.dimension,
        mean: input.mean,
        confidence: input.confidence,
        alpha: input.alpha,
        beta: input.beta,
        traitMean: input.traitMean ?? null,
        recentMean: input.recentMean ?? null,
        lastObservedAt: input.lastObservedAt ?? null,
        sourceMix: input.sourceMix ?? {},
      };
      const idx = profiles.findIndex(
        (p) =>
          p.participantId === input.participantId &&
          p.dimension === input.dimension,
      );
      if (idx >= 0) profiles[idx] = next;
      else profiles.push(next);
      return next;
    },
    async appendObservation(input) {
      const row: QualityObservation = {
        id: `obs_${++obsSeq}`,
        participantId: input.participantId,
        studyId: input.studyId ?? null,
        attemptId: input.attemptId ?? null,
        completionId: input.completionId ?? null,
        dimension: input.dimension,
        signalKind: input.signalKind,
        value: input.value,
        weight: input.weight,
        observedAt: input.observedAt ?? new Date(),
        metadata: input.metadata ?? {},
      };
      observations.push(row);
      return row;
    },
    async appendObservationIfNew(input) {
      if (input.completionId != null) {
        const exists = observations.some(
          (o) =>
            o.completionId === input.completionId &&
            o.dimension === input.dimension,
        );
        if (exists) return null;
      }
      return store.appendObservation(input);
    },
    async listObservations(participantId, dimension) {
      return observations
        .filter(
          (o) => o.participantId === participantId && o.dimension === dimension,
        )
        .sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime());
    },
    // Targeting specs are persisted in memory so the #47 task-list filter behaves
    // in `next dev` (no DATABASE_URL) the same as against Postgres: a spec written
    // via upsert is readable, and getLatest returns the highest specVersion.
    async getLatestTargetingSpec(studyId) {
      return (
        specs
          .filter((s) => s.studyId === studyId)
          .sort((a, b) => b.specVersion - a.specVersion)[0] ?? null
      );
    },
    async upsertTargetingSpec(input) {
      const next: StudyTargetingSpec = {
        id: `spec_dev_${++specSeq}`,
        studyId: input.studyId,
        specVersion: input.specVersion,
        qualityWeights: input.qualityWeights ?? {},
        minimums: input.minimums ?? {},
        quotas: input.quotas ?? {},
        explorationRate: input.explorationRate ?? 0,
        createdAt: new Date(),
      };
      const idx = specs.findIndex(
        (s) =>
          s.studyId === input.studyId && s.specVersion === input.specVersion,
      );
      const existing = idx >= 0 ? specs[idx] : undefined;
      if (existing) {
        // Preserve the original id/createdAt on a re-write of the same version.
        next.id = existing.id;
        next.createdAt = existing.createdAt;
        specs[idx] = next;
      } else {
        specs.push(next);
      }
      return next;
    },
  };
  return store;
}

/** The dev-only quality deps for the completion simulator (#46, in-memory). */
export function devQualityDeps(): Omit<RecordCompletionQualityDeps, "now"> {
  assertDevInMemory();
  if (!gq.__senuDevQualityStore) gq.__senuDevQualityStore = memQualityStore();
  return {
    quality: gq.__senuDevQualityStore,
    // No prior distribution in the local single-completion demo ⇒ pre-warmup ⇒
    // attentive_deliberateness is skipped; protocol + reliability still emit.
    async getStudyResponseTimeStats() {
      return { count: 0, mean: 0, stddev: 0 };
    },
  };
}

/** The shape the dev-complete route returns to the client. */
export interface DevCompleteResult {
  status: number;
  body: Record<string, unknown>;
}

/**
 * DB-backed dev completion simulator (non-production). Signs a clean, quality-ok
 * completion for the caller's OWN live attempt and records it through the REAL
 * `verifyCompletion` → `applyCompletion` → quality authority — the same path the
 * console `/api/complete` webhook uses — against Postgres. This closes the
 * participant loop locally for ANY console-created study, not just the in-memory
 * demo seed.
 *
 * The completion is signed with the study's resolved HMAC secret. The resolver
 * falls back to a stable per-ref dev secret so a study whose `hmacSecretRef` names
 * an env var that isn't set locally (the common case for hand-created studies) is
 * still completable — verify and sign use the SAME resolver, so the signature is
 * always valid. Reuses the env ledger accounts + per-completion price the real
 * authority reads; the bonus auto-releases on a clean play exactly as in prod.
 */
export async function devCompleteWithDb(
  token: string,
  participantId: string,
): Promise<DevCompleteResult> {
  const database = db();
  if (!database) {
    // Only reached with DATABASE_URL set; defensive.
    return { status: 500, body: { ok: false, reason: "no_database" } };
  }

  // Dev resolver: real env secret, else a deterministic per-ref dev fallback.
  const resolveSecret = (ref: string): string =>
    process.env[ref] ?? `senu-dev-secret::${ref}`;
  const verify = createVerifyDeps(database, resolveSecret);

  const attempt = await verify.getAttemptByToken(token);
  if (
    !attempt ||
    attempt.participantId !== participantId ||
    attempt.status !== "issued" ||
    isExpired(attempt.expiresAt, new Date())
  ) {
    return { status: 404, body: { ok: false, reason: "no_live_attempt" } };
  }

  const study = await verify.getStudyById(attempt.studyId);
  if (!study) {
    return { status: 404, body: { ok: false, reason: "study_not_found" } };
  }

  // A clean, quality-ok play: attention pass + a duration that is never
  // "borderline-fast". For a study with an established response-time distribution
  // (#45) a bare `minTimeS + 30` can sit well below the observed mean, so the
  // z-score gate would flag this simulated play as suspiciously fast and WITHHOLD
  // the bonus — defeating the dev path. Anchor the duration at/above the study's
  // mean (+1σ headroom) so the z-score is non-negative; pre-warmup studies report
  // mean 0, so the floor wins. (Slow is never penalised — only fast is.)
  const rt = await verify.getStudyResponseTimeStats(attempt.studyId);
  const aboveMean = rt.count > 0 ? Math.ceil(rt.mean + rt.stddev) : 0;
  const durationS = Math.max(study.minTimeS + 30, aboveMean, 60);

  // Declare an arm ONLY for experiments (validated against the study's
  // armValues); data-collection studies carry no arm.
  const arm =
    study.mode === "experiment" ? (study.armValues?.[0] ?? null) : null;
  const payload = { simulated: true } as const;
  const body = {
    attempt_id: attempt.id,
    token: attempt.token,
    arm,
    attention: true,
    duration_s: durationS,
    payload_checksum: checksumPayload(payload),
    payload,
    nonce: randomUUID(),
  };
  const signature = signPayload(study.hmacSecret, body);

  const verified = await verifyCompletion(
    { rawBody: JSON.stringify(body), signature },
    verify,
  );
  if (!verified.ok) {
    // Persist a fraud flag if the verifier asked for one (mirrors the authority).
    if (verified.flag) {
      await createCompletionRepo(database).flagFraud(
        verified.flag.attemptId,
        verified.flag.kind,
      );
    }
    return { status: 422, body: { ok: false, reason: verified.reason } };
  }

  const apply: ApplyCompletionDeps = {
    completion: createCompletionRepo(database),
    queue: new InMemoryQueue(),
  };
  const accounts: LedgerAccountIds = {
    cost: requireDevEnv("SENU_LEDGER_COST_ACCOUNT_ID"),
    payout: requireDevEnv("SENU_LEDGER_PAYOUT_ACCOUNT_ID"),
  };
  const basePaise =
    verified.normalized.basePaise ??
    BigInt(process.env.SENU_COMPLETION_PRICE_PAISE ?? "0");
  const bonusPaise =
    verified.normalized.bonusPaise ??
    BigInt(process.env.SENU_COMPLETION_BONUS_PAISE ?? "0");

  const result = await applyCompletion(
    {
      normalized: verified.normalized,
      basePaise,
      bonusPaise,
      bonusAutoRelease: shouldAutoReleaseBonus(verified.normalized),
      accounts,
    },
    apply,
  );
  if (result.duplicate) {
    return { status: 409, body: { ok: false, reason: "duplicate_completion" } };
  }

  // BEST-EFFORT, POST-COMMIT respondent-quality emission (#46) — like the real
  // authority, wrapped so a quality error never fails the recorded completion.
  try {
    await recordCompletionQualitySignals(
      {
        participantId: verified.normalized.participantId,
        studyId: verified.normalized.studyId,
        attemptId: verified.normalized.attemptId,
        completionId: result.completionId,
        durationS: verified.normalized.durationS,
      },
      {
        quality: createQualityStore(database),
        getStudyResponseTimeStats: (studyId: string) =>
          verify.getStudyResponseTimeStats(studyId),
        now: () => new Date(),
      },
    );
  } catch (err) {
    console.error("[dev/complete:db] quality emission failed (ignored):", err);
  }

  return {
    status: 200,
    body: {
      ok: true,
      amountPaise: Number(basePaise),
      bonusPaise: Number(bonusPaise),
      bonusReleased: result.bonusReleased,
      simulated: true,
    },
  };
}

function requireDevEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set (dev completion simulator)`);
  return v;
}

// ---------------------------------------------------------------------------
// Study-Studio "Guess the Price" native runtime (epic #87, build 3/5)
//
// The spec-driven game's SERVER edge. The browser plays the persona → arm →
// trial → buy flow, but EVERY trust decision is here, server-side:
//   • the ARM is assigned server-side (seeded by the attempt token), NEVER read
//     from the client — exactly the startTask discipline;
//   • the HMAC SECRET is resolved from an env var name and never leaves this
//     `server-only` module (the browser holds neither secret nor signature);
//   • the completion is built into the EXACT canonical body the existing
//     `verifyCompletion` authority verifies, signed, and recorded through that
//     same verify→apply→quality path.
// The buy/keep choice rides the export (`bought`) but NEVER changes the payout
// (the study's flat price); "which arm is control" is declared Sidira-side.
// ---------------------------------------------------------------------------

/** The GameTemplate id the native runtime understands (Guess the Price). A
 * DB-backed study is renderable by this runtime ONLY when its current spec
 * instantiates this template. */
const GUESS_THE_PRICE_TEMPLATE_ID = "guess_the_price.v1";

/**
 * Resolve the `StudySpec` the runtime renders for `studyId` (build 5/5). DB path:
 * the persisted CURRENT spec (`study_specs.config` via `studies.current_spec_id`),
 * keyed by the UUID study id — the durable, multi-instance source of truth a
 * console launch wrote. No-DB dev/CI path: the fixture spec, but ONLY for the
 * fixture slug `GUESS_THE_PRICE_STUDY_ID`. Returns null when the study is unknown,
 * has no bound spec, or its spec is not a Guess-the-Price template (so the runtime
 * never renders a study it can't drive). REPLACES the PR3 hard-coded fixture: a
 * real launched study is now resolvable; the fixture stays the no-DB dev path.
 */
export async function resolveGuessThePriceSpec(
  studyId: string,
): Promise<StudySpec | null> {
  const database = db();
  if (database) {
    const current = await createStudySpecRepo(database).getCurrentStudySpec(
      studyId,
    );
    if (!current || current.templateId !== GUESS_THE_PRICE_TEMPLATE_ID) {
      return null;
    }
    return current.spec;
  }
  // No-DB dev/CI: only the fixture slug renders, from the fixture spec.
  if (studyId !== GUESS_THE_PRICE_STUDY_ID) return null;
  return buildDefaultGuessThePriceSpec();
}

/**
 * #121: does this study allow repeat participants? Read from the study row in the
 * DB path; FALSE in the no-DB fixture path (the dev/CI fixtures are single-attempt,
 * so the sticky-arm seed there is always the token — byte-identical to today). Used
 * to compute the arm SEED (`armSeed`): for a repeat study the arm must be sticky per
 * participant, not per attempt, so a returning participant lands in the SAME arm.
 *
 * Resolved IDENTICALLY at the page render and at submit so the arm shown and the arm
 * signed can never diverge. Failure-safe: any read hiccup ⇒ false ⇒ token-seeded
 * (the conservative default — a normal single-attempt assignment, never a wrong-arm
 * surprise on a non-repeat study).
 */
export async function resolveStudyAllowRepeat(studyId: string): Promise<boolean> {
  const database = db();
  if (!database) return false;
  // NO swallow: a DB read error PROPAGATES (the page already can't render without the
  // DB — it resolves the spec + the live-attempt gate from it). Failing CLOSED here
  // matters for the sticky-arm invariant (codex P2): if this silently returned false
  // on a transient error, the page would render a TOKEN-seeded arm while submit (which
  // reads the study row) signs a PARTICIPANT-sticky arm — a "shown arm ≠ signed arm"
  // divergence. (Belt-and-suspenders: the completion AUTHORITY also rejects a mismatch
  // via `getPriorArmForParticipantStudy`, so a divergence can never contaminate the
  // A/B — it would only reject that one completion. Failing closed avoids even that.)
  return createStudySpecRepo(database).getStudyAllowRepeat(studyId);
}

/**
 * The arm SEED for an attempt on `studyId` by `participantId` (#121). For a normal
 * study it is the attempt `token` (byte-identical to the prior behaviour); for a
 * repeat-enabled study it is a sticky per-participant value so every attempt by the
 * same participant on the same study lands in the SAME arm (no within-subject
 * contamination of a between-subject A/B). The seed NEVER crosses to the client.
 */
export async function resolveArmSeed(
  token: string,
  participantId: string,
  studyId: string,
): Promise<string> {
  const allowRepeat = await resolveStudyAllowRepeat(studyId);
  return armSeed({ token, participantId, studyId, allowRepeat });
}

/** Assign THIS attempt's arm server-side from the study's spec, deterministically
 * seeded by `seed` — the same value used to render the trial and to sign the
 * completion. The seed is server-known (`armSeed`: the attempt token for a normal
 * study, or a sticky per-participant value for a repeat study — #121), so the
 * browser can never influence the assignment. The spec is resolved by the caller
 * (DB or fixture); the arm always comes from the SAME spec the study launched under.
 * For a NON-repeat study the seed IS the token, so behaviour is byte-identical. */
export function resolveGuessThePriceArm(
  spec: StudySpec,
  seed: string,
): {
  arm: StudyArm;
  trial: TrialParams;
} {
  const arm = assignArm(spec, seed);
  return { arm, trial: trialParamsForArm(arm) };
}

/** The view-model the game route's server component hands the client: the
 * server-assigned arm's TRIAL params (anchor or not) — NOT the arm's role/name, so
 * the participant can't infer the manipulation. The arm name only appears in the
 * signed completion, never in client state. */
export interface GuessThePriceView {
  anchorShown: boolean;
  anchorLabel: string | null;
}

export function guessThePriceView(spec: StudySpec, seed: string): GuessThePriceView {
  const { trial } = resolveGuessThePriceArm(spec, seed);
  return { anchorShown: trial.anchorShown, anchorLabel: trial.anchorLabel };
}

/**
 * The native Guess-the-Price runtime is now available BOTH no-DB (the fixture
 * slug + spec) AND DB-backed (build 5/5: a real `study_specs`-resolved spec, UUID
 * study id, and a durable `attempts.play_started_at` clock that survives across
 * instances/restarts). The PR3 `runtime_unavailable` DB gate is discharged. A
 * specific study is renderable only if `resolveGuessThePriceSpec` resolves it.
 */
export function guessThePriceRuntimeAvailable(): boolean {
  return true;
}

/**
 * Server-side gate for the game PAGE: is `token` a LIVE (issued, unexpired)
 * attempt owned by `participantId` for `studyId`? The page calls this BEFORE
 * rendering, so a stale / used / cross-study launch link never lets a participant
 * do unrewarded work (codex P2). In-memory fixture path only (PR 3/5 scope).
 */
export async function isLiveGuessThePriceAttempt(
  token: string,
  participantId: string,
  studyId: string,
): Promise<boolean> {
  const database = db();
  if (database) {
    // DB path (build 5/5): the attempt row is the authority. Live = issued,
    // unexpired, owned by this participant, scoped to this study.
    const verify = createVerifyDeps(database, (ref) => ref);
    const attempt = await verify.getAttemptByToken(token);
    return (
      !!attempt &&
      attempt.participantId === participantId &&
      attempt.studyId === studyId &&
      attempt.status === "issued" &&
      !isExpired(attempt.expiresAt, new Date())
    );
  }
  // No-DB dev/CI fixture path.
  const attempt = devFindLiveAttempt(token, participantId);
  return !!attempt && attempt.studyId === studyId;
}

/** Validate the client-submitted persona against the template's allow-lists.
 * Returns a clean covariate record, or null if any value is off-list/missing —
 * an invalid persona is rejected (it would be dropped at export anyway). */
export function validateGuessThePricePersona(
  raw: unknown,
): GuessThePricePersona | null {
  if (raw === null || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const out: GuessThePricePersona = {};
  for (const [id, allow] of Object.entries(GUESS_THE_PRICE_PERSONA_ALLOW)) {
    const v = obj[id];
    if (typeof v !== "string" || !allow.includes(v)) return null;
    out[id] = v;
  }
  return out;
}

/**
 * Server-recorded play-START, keyed by attempt token. The game PAGE records the
 * start when it loads (server-side); the SUBMIT derives the duration from it — so
 * the anti-fast-play floor is bounded by a SERVER clock, not a client-supplied
 * `durationS` a direct POST could inflate (codex P1).
 *
 * DB path (build 5/5, discharges the #90 deferral): the start is the
 * `attempts.play_started_at` COLUMN — a single row, durable across server
 * instances and restarts. The PR3 process-local `globalThis` map randomly
 * mis-measured duration across instances (a play started on instance A then
 * submitted on instance B saw no start → `too_fast`). The column is the fix. The
 * in-memory map is kept ONLY for the no-DB dev/CI path.
 */
const gStarts = globalThis as { __senuGtpStarts?: Map<string, number> };
function gtpStarts(): Map<string, number> {
  return (gStarts.__senuGtpStarts ??= new Map());
}

/** Record the server-side play-start for a token (idempotent: FIRST WRITE WINS,
 * so a reload can't reset the clock to dodge the fast-play floor). DB path writes
 * the durable `attempts.play_started_at` column atomically; no-DB writes the map. */
export async function recordGuessThePriceStart(
  token: string,
  now: number = Date.now(),
): Promise<void> {
  const database = db();
  if (database) {
    await createStudySpecRepo(database).recordPlayStart(token, new Date(now));
    return;
  }
  const starts = gtpStarts();
  if (!starts.has(token)) starts.set(token, now);
}

/** The SERVER-measured elapsed seconds since play-start, or 0 if no start was
 * recorded (a direct POST that never loaded the page → 0 → rejected `too_fast`).
 * DB path reads the durable `attempts.play_started_at` column; no-DB reads the map. */
async function guessThePriceServerDurationS(
  token: string,
  now: number = Date.now(),
): Promise<number> {
  const database = db();
  if (database) {
    return createStudySpecRepo(database).serverPlayDurationS(token, new Date(now));
  }
  const start = gtpStarts().get(token);
  if (start === undefined) return 0;
  return Math.max(0, Math.floor((now - start) / 1000));
}

/** The client-submitted outcome of one Guess-the-Price play. */
export interface GuessThePriceSubmission {
  token: string;
  persona: GuessThePricePersona;
  /** The primary outcome (conversion): did they buy at the shown price? */
  bought: boolean;
  /** The RAW comprehension choice the participant picked. Graded SERVER-SIDE
   * (the client is never trusted to assert pass/fail — codex P1). */
  comprehensionChoice: string | null;
}

/** Build the signed completion body for a Guess-the-Price submission. The arm is
 * (re)assigned SERVER-SIDE here from the study's spec + token — any arm the client
 * might send is ignored. The secret is resolved server-side; the returned body +
 * signature are exactly what `verifyCompletion` expects. The caller supplies the
 * SERVER-measured `durationS` (from the durable play-start) so this stays pure. */
function buildGuessThePriceCompletion(
  spec: StudySpec,
  attemptId: string,
  sub: GuessThePriceSubmission,
  durationS: number,
  secret: string,
  /** #121 arm SEED (sticky per participant on a repeat study; the token otherwise) —
   * computed by the caller so render + signature use the SAME seed. */
  seed: string,
): { body: ReturnType<typeof buildCompletionBody>; signature: string } {
  const { arm } = resolveGuessThePriceArm(spec, seed);
  const payload = buildGuessThePricePayload({
    arm: arm.name,
    persona: sub.persona,
    bought: sub.bought,
  });
  // ATTENTION is graded SERVER-SIDE (codex P1): the comprehension correct answer
  // lives here, so the client's raw choice is checked against it — a direct POST
  // can never assert `attention: true` for itself. A wrong/absent choice fails the
  // gate (`attention_fail` in verifyCompletion), so the play is rejected, not paid.
  const attention = sub.comprehensionChoice === GUESS_THE_PRICE_COMPREHENSION.correctValue;
  // DURATION is SERVER-measured from the recorded play-start (codex P1) — never a
  // client-supplied value. A direct POST that never loaded the page has no start →
  // 0s → rejected by the `too_fast` HARD gate. Slowness is never penalised.
  const body = buildCompletionBody({
    attemptId,
    token: sub.token,
    arm: arm.name,
    payload,
    payloadChecksum: checksumPayload(payload),
    attention,
    durationS,
    nonce: randomUUID(),
  });
  return { body, signature: signPayload(secret, body) };
}

/**
 * Record a Guess-the-Price completion through the REAL verify→apply→quality
 * authority — the SAME path the console `/api/complete` webhook uses. Two paths:
 *
 *  • DB-backed (build 5/5): the study + spec are resolved from Postgres
 *    (`study_specs` via `studies.current_spec_id`), the arm is assigned from the
 *    PERSISTED spec, the duration is read from the durable `attempts.play_started_at`
 *    column, and the completion is verified + applied through the real
 *    `verifyCompletion → applyCompletion → quality` DB authority (env ledger
 *    accounts + per-study price — identical to `/api/complete` and `devCompleteWithDb`).
 *  • No-DB fixture (dev/CI): the same flow against the in-memory simulator + fixture spec.
 *
 * Common to both: (1) find the CALLER's own live attempt, (2) scope it to the URL
 * `studyId` (no cross-study pay — codex), (3) build + SIGN the canonical completion
 * server-side (arm re-assigned from the spec; attention graded server-side;
 * duration the SERVER clock). The buy/keep choice never changes the flat payout.
 */
export async function submitGuessThePrice(
  sub: GuessThePriceSubmission,
  participantId: string,
  studyId: string,
): Promise<DevCompleteResult> {
  const database = db();
  if (database) {
    return submitGuessThePriceWithDb(database, sub, participantId, studyId);
  }
  return submitGuessThePriceInMemory(sub, participantId, studyId);
}

/** DB-backed GTP submit (build 5/5): real `study_specs` spec, durable play-start,
 * the real verify→apply→quality DB authority. Mirrors `devCompleteWithDb`'s wiring
 * but with the REAL game completion (persona, bought, server-graded attention). */
async function submitGuessThePriceWithDb(
  database: NonNullable<ReturnType<typeof db>>,
  sub: GuessThePriceSubmission,
  participantId: string,
  studyId: string,
): Promise<DevCompleteResult> {
  // Resolve the persisted spec for the study (and confirm it's a GTP study).
  const spec = await resolveGuessThePriceSpec(studyId);
  if (!spec) {
    return { status: 404, body: { ok: false, reason: "unknown_study" } };
  }

  // The study's HMAC secret is resolved from its `hmacSecretRef`. In PRODUCTION a
  // missing ref is a HARD FAILURE — this is a real participant payout path, so it
  // must never sign/verify with an insecure deterministic fallback (that would let
  // anyone forge a paid completion). The dev fallback keeps the no-secret local
  // loop runnable ONLY when NODE_ENV !== production; verify + sign use the SAME
  // resolver so the signature is always valid. (The /api/complete authority + the
  // Split-the-Loot path are untouched — they resolve their own secrets.)
  const resolveSecret = (ref: string): string => {
    const v = process.env[ref];
    if (v) return v;
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        `${ref} must be set in production (no insecure HMAC fallback on the payout path)`,
      );
    }
    return `senu-dev-secret::${ref}`;
  };
  const verify = createVerifyDeps(database, resolveSecret);

  const attempt = await verify.getAttemptByToken(sub.token);
  if (
    !attempt ||
    attempt.participantId !== participantId ||
    attempt.status !== "issued" ||
    isExpired(attempt.expiresAt, new Date())
  ) {
    return { status: 404, body: { ok: false, reason: "no_live_attempt" } };
  }
  // SCOPE to the study the URL names — no cross-study pay (codex P1).
  if (attempt.studyId !== studyId) {
    return { status: 404, body: { ok: false, reason: "wrong_study" } };
  }

  const study = await verify.getStudyById(attempt.studyId);
  if (!study) {
    return { status: 404, body: { ok: false, reason: "study_not_found" } };
  }

  // SERVER-measured duration from the durable play-start column (codex P1).
  const durationS = await guessThePriceServerDurationS(sub.token);
  // #121 STICKY arm seed: per-participant on a repeat study (study row's flag), the
  // token otherwise — computed from the SAME (token, participant, study) the page
  // render used, so the arm signed here matches the arm shown. `study` was resolved
  // above via verify deps and carries `allowRepeatParticipants`.
  const armSeedValue = armSeed({
    token: sub.token,
    participantId,
    studyId,
    allowRepeat: study.allowRepeatParticipants ?? false,
  });
  const { body, signature } = buildGuessThePriceCompletion(
    spec,
    attempt.id,
    sub,
    durationS,
    study.hmacSecret,
    armSeedValue,
  );

  const verified = await verifyCompletion(
    { rawBody: JSON.stringify(body), signature },
    verify,
  );
  if (!verified.ok) {
    if (verified.flag) {
      await createCompletionRepo(database).flagFraud(
        verified.flag.attemptId,
        verified.flag.kind,
      );
    }
    return { status: 422, body: { ok: false, reason: verified.reason } };
  }

  const apply: ApplyCompletionDeps = {
    completion: createCompletionRepo(database),
    queue: new InMemoryQueue(),
  };
  const accounts: LedgerAccountIds = {
    cost: requireDevEnv("SENU_LEDGER_COST_ACCOUNT_ID"),
    payout: requireDevEnv("SENU_LEDGER_PAYOUT_ACCOUNT_ID"),
  };
  const basePaise =
    verified.normalized.basePaise ??
    BigInt(process.env.SENU_COMPLETION_PRICE_PAISE ?? "0");
  const bonusPaise =
    verified.normalized.bonusPaise ??
    BigInt(process.env.SENU_COMPLETION_BONUS_PAISE ?? "0");

  const result = await applyCompletion(
    {
      normalized: verified.normalized,
      basePaise,
      bonusPaise,
      bonusAutoRelease: shouldAutoReleaseBonus(verified.normalized),
      accounts,
    },
    apply,
  );
  if (result.duplicate) {
    return { status: 409, body: { ok: false, reason: "duplicate_completion" } };
  }

  try {
    await recordCompletionQualitySignals(
      {
        participantId: verified.normalized.participantId,
        studyId: verified.normalized.studyId,
        attemptId: verified.normalized.attemptId,
        completionId: result.completionId,
        durationS: verified.normalized.durationS,
      },
      {
        quality: createQualityStore(database),
        getStudyResponseTimeStats: (sid: string) =>
          verify.getStudyResponseTimeStats(sid),
        now: () => new Date(),
      },
    );
  } catch (err) {
    console.error("[game/submit:db] quality emission failed (ignored):", err);
  }

  return {
    status: 200,
    body: {
      ok: true,
      arm: verified.normalized.arm,
      bought: sub.bought,
      amountPaise: Number(basePaise),
      bonusPaise: Number(bonusPaise),
      bonusReleased: result.bonusReleased,
    },
  };
}

/** No-DB fixture GTP submit (dev/CI): the in-memory simulator path. */
async function submitGuessThePriceInMemory(
  sub: GuessThePriceSubmission,
  participantId: string,
  studyId: string,
): Promise<DevCompleteResult> {
  const spec = await resolveGuessThePriceSpec(studyId);
  if (!spec) {
    return { status: 404, body: { ok: false, reason: "unknown_study" } };
  }

  const attempt = devFindLiveAttempt(sub.token, participantId);
  if (!attempt) {
    return { status: 404, body: { ok: false, reason: "no_live_attempt" } };
  }
  // SCOPE the submission to the study the URL names (codex P1).
  if (attempt.studyId !== studyId) {
    return { status: 404, body: { ok: false, reason: "wrong_study" } };
  }
  const durationS = await guessThePriceServerDurationS(sub.token);
  // No-DB fixture: single-attempt, repeats off ⇒ the seed IS the token (byte-identical
  // to the prior behaviour). `armSeed` returns the token unchanged when allowRepeat is
  // false, so this is purely explicit, not a behaviour change.
  const armSeedValue = armSeed({
    token: sub.token,
    participantId,
    studyId,
    allowRepeat: false,
  });
  const { body, signature } = buildGuessThePriceCompletion(
    spec,
    attempt.id,
    sub,
    durationS,
    guessThePriceHmacSecret(),
    armSeedValue,
  );

  const verified = await verifyCompletion(
    { rawBody: JSON.stringify(body), signature },
    devVerifyDeps(),
  );
  if (!verified.ok) {
    return { status: 422, body: { ok: false, reason: verified.reason } };
  }

  let result;
  try {
    result = devRecordSimulatedCompletion(verified.normalized, {
      bonusReleased: shouldAutoReleaseBonus(verified.normalized),
    });
  } catch (e) {
    if (e instanceof DuplicateSimulatedCompletionError) {
      return { status: 409, body: { ok: false, reason: "duplicate_completion" } };
    }
    throw e;
  }

  try {
    await recordCompletionQualitySignals(
      {
        participantId: verified.normalized.participantId,
        studyId: verified.normalized.studyId,
        attemptId: verified.normalized.attemptId,
        completionId: result.completionId,
        durationS: verified.normalized.durationS,
      },
      { ...devQualityDeps(), now: () => new Date() },
    );
  } catch (err) {
    console.error("[game/submit] quality emission failed (ignored):", err);
  }

  return {
    status: 200,
    body: {
      ok: true,
      arm: verified.normalized.arm,
      bought: sub.bought,
      amountPaise: Number(result.amountPaise),
      bonusPaise: Number(result.bonusPaise),
      bonusReleased: result.bonusReleased,
    },
  };
}

// ---------------------------------------------------------------------------
// Counter-Intuition Battery native runtime (epic #98, build B/3)
//
// The spec-driven battery game's SERVER edge — the MULTI-item sibling of the
// Guess-the-Price runtime above (which stays byte-identical). The browser plays a
// persona → comprehension → 6 shuffled items flow, but EVERY trust decision is
// here, server-side:
//   • each item's ARM is assigned server-side, seeded by (token, item id), NEVER
//     read from the client — the same `assignArm` discipline, applied per item;
//   • the HMAC SECRET is resolved from an env-var NAME and never leaves this
//     `server-only` module;
//   • the completion is built into the EXACT canonical body `verifyCompletion`
//     verifies, signed under the constant `battery` top-level arm, and recorded
//     through the SAME verify→apply→quality path as GTP and `/api/complete`.
// The per-item choices ride the export but NEVER change ₹ (flat study price).
// ---------------------------------------------------------------------------

/**
 * Resolve the `BatteryStudySpec` the runtime renders for `studyId`. DB path: the
 * persisted CURRENT battery spec (`study_specs.config` via `studies.current_spec_id`,
 * validated through `parseBatterySpec`), keyed by the UUID study id — what a PR-C
 * console launch will write. No-DB dev/CI path: the fixture battery spec, but ONLY
 * for the fixture slug. Returns null when the study is unknown, has no bound spec,
 * or its spec is not a battery template — so the runtime never renders a study it
 * can't drive.
 */
export async function resolveBatterySpec(
  studyId: string,
): Promise<BatteryStudySpec | null> {
  const database = db();
  if (database) {
    const current = await createStudySpecRepo(database).getCurrentBatterySpec(
      studyId,
    );
    if (!current || current.templateId !== COUNTER_INTUITION_BATTERY_TEMPLATE_ID) {
      return null;
    }
    return current.spec;
  }
  // No-DB dev/CI: only the fixture slug renders, from the fixture spec.
  if (studyId !== COUNTER_INTUITION_BATTERY_STUDY_ID) return null;
  return buildDefaultBatterySpec();
}

/** Is `studyId` a battery study renderable by the battery runtime? Used by the
 * game PAGE to branch: a battery spec → battery runtime; else fall through to the
 * Guess-the-Price runtime (byte-identical). */
export async function isBatteryStudy(studyId: string): Promise<boolean> {
  return (await resolveBatterySpec(studyId)) !== null;
}

/** The per-item view-models the battery PAGE hands the client: each item's
 * SERVER-resolved arm copy + choices, in the participant's per-attempt shuffled
 * order. The arm NAME never crosses to the client; the submit re-derives it.
 *
 * `lang` selects the display language (default `en`, the AUTHORITATIVE fallback;
 * `ta` is a DRAFT translation that falls back to `en` when a string is absent).
 * Parameterized for a future per-participant locale source — none exists yet (the
 * PWA splash language is a client UI choice, not on the session), so the page
 * defaults to `en`. */
export function batteryViews(
  spec: BatteryStudySpec,
  token: string,
  lang: "en" | "ta" = "en",
): BatteryItemView[] {
  return resolveBatteryViews(spec, token, lang);
}

/** Validate the client-submitted persona against the battery template's
 * allow-lists. Returns a clean covariate record, or null if any value is
 * off-list/missing (an invalid persona would be dropped at export anyway). Mirrors
 * `validateGuessThePricePersona`. */
export function validateBatteryPersona(raw: unknown): BatteryPersona | null {
  if (raw === null || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const out: BatteryPersona = {};
  for (const [id, allow] of Object.entries(
    COUNTER_INTUITION_BATTERY_PERSONA_ALLOW,
  )) {
    const v = obj[id];
    if (typeof v !== "string" || !allow.includes(v)) return null;
    out[id] = v;
  }
  return out;
}

/** One client-submitted battery item outcome: the item id + the chosen value. No
 * arm (the server re-derives it from the token), no signature, no secret. */
export interface BatteryOutcomeInput {
  item_id: string;
  value: string;
}

/** The client-submitted outcome of one battery play. The client sends NO arms, NO
 * signature, NO secret — only the persona, the raw comprehension choice (graded
 * server-side), and the per-item chosen values. */
export interface BatterySubmission {
  token: string;
  persona: BatteryPersona;
  comprehensionChoice: string | null;
  outcomes: BatteryOutcomeInput[];
}

/**
 * Build the signed battery completion body. For EACH spec item the arm is
 * (re)assigned SERVER-SIDE from (token, item id) — any arm the client might send is
 * ignored. The submitted value is validated against THAT arm's allow-list; an
 * off-list / missing value is rejected (null return) so a direct POST can't record
 * an off-menu outcome. The per-item boolean outcome is derived server-side
 * (`batteryItemOutcome`). The completion is signed under the constant `battery`
 * top-level arm; the per-item arms live in the payload. Returns null on any invalid
 * item outcome (the route maps that to a 400).
 */
function buildBatteryCompletion(
  spec: BatteryStudySpec,
  attemptId: string,
  sub: BatterySubmission,
  durationS: number,
  secret: string,
  /** #121 arm SEED base (sticky per participant on a repeat study; the token
   * otherwise). Per-item arms namespace it by item id, so stickiness holds per item. */
  seed: string,
):
  | { body: ReturnType<typeof buildCompletionBody>; signature: string }
  | { error: "invalid_outcomes" } {
  // Index the submitted outcomes by item id (last value wins; a missing item is
  // caught below). The client cannot add items the spec doesn't declare.
  const submitted = new Map<string, string>();
  for (const o of sub.outcomes) {
    if (o && typeof o.item_id === "string" && typeof o.value === "string") {
      submitted.set(o.item_id, o.value);
    }
  }

  const controlWeight = spec.randomization.allocation[0] ?? 0.5;
  const results: BatteryItemResult[] = [];
  for (const item of spec.items) {
    // SCORED (AB) items get a server-assigned arm from (token, item id); a FORWARD
    // (preference) item has NO arm (single condition) — its `arm` stays undefined
    // and is omitted from the payload (matching the v2 export schema). The
    // allow-list resolution for a preference item ignores the arm (it renders its
    // single `choices`), so the assignment only matters for AB items.
    const arm: BatteryArm = assignBatteryItemArm(
      seed,
      item.id,
      controlWeight,
    );
    const value = submitted.get(item.id);
    // Each declared item must carry a value that is on THAT arm's allow-list.
    if (
      value === undefined ||
      !batteryItemAllowedValues(item, arm).includes(value)
    ) {
      return { error: "invalid_outcomes" };
    }
    results.push({
      id: item.id,
      // Omit the arm for a preference item — it has no condition (no `<id>.arm`).
      ...(item.kind === "ab" ? { arm } : {}),
      outcome: batteryItemOutcome(item.id, value),
    });
  }

  const payload = buildBatteryPayload({ persona: sub.persona, items: results });
  // ATTENTION graded SERVER-SIDE (the correct answer lives here; the client's raw
  // choice is checked against it — a direct POST can't assert its own pass).
  const attention =
    sub.comprehensionChoice === COUNTER_INTUITION_BATTERY_COMPREHENSION.correctValue;
  const body = buildCompletionBody({
    attemptId,
    token: sub.token,
    // The constant top-level arm — `verifyCompletion`'s experiment arm check passes
    // because the battery study declares `armValues: ["battery"]`.
    arm: BATTERY_TOP_LEVEL_ARM,
    payload,
    payloadChecksum: checksumPayload(payload),
    attention,
    durationS,
    nonce: randomUUID(),
  });
  return { body, signature: signPayload(secret, body) };
}

/**
 * Record a battery completion through the REAL verify→apply→quality authority —
 * the SAME path GTP and `/api/complete` use. DB-backed (PR C: a `study_specs`-
 * resolved battery spec, durable play-start, the real DB authority) or no-DB
 * fixture (dev/CI). Common to both: find the CALLER's own live attempt, scope it to
 * the URL `studyId`, build + SIGN the canonical completion server-side (per-item
 * arms re-assigned from the token; attention graded server-side; duration the
 * SERVER clock). The per-item choices never change the flat payout.
 */
export async function submitBattery(
  sub: BatterySubmission,
  participantId: string,
  studyId: string,
): Promise<DevCompleteResult> {
  const database = db();
  if (database) {
    return submitBatteryWithDb(database, sub, participantId, studyId);
  }
  return submitBatteryInMemory(sub, participantId, studyId);
}

/** DB-backed battery submit (PR C path): real `study_specs` battery spec, durable
 * play-start, the real verify→apply→quality DB authority. Mirrors
 * `submitGuessThePriceWithDb`. */
async function submitBatteryWithDb(
  database: NonNullable<ReturnType<typeof db>>,
  sub: BatterySubmission,
  participantId: string,
  studyId: string,
): Promise<DevCompleteResult> {
  const spec = await resolveBatterySpec(studyId);
  if (!spec) {
    return { status: 404, body: { ok: false, reason: "unknown_study" } };
  }

  // PRODUCTION: a missing HMAC ref is a HARD FAILURE (real payout path); the dev
  // fallback keeps the no-secret local loop runnable when NODE_ENV !== production.
  // Sign + verify use the SAME resolver so the signature is always valid.
  const resolveSecret = (ref: string): string => {
    const v = process.env[ref];
    if (v) return v;
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        `${ref} must be set in production (no insecure HMAC fallback on the payout path)`,
      );
    }
    return `senu-dev-secret::${ref}`;
  };
  const verify = createVerifyDeps(database, resolveSecret);

  const attempt = await verify.getAttemptByToken(sub.token);
  if (
    !attempt ||
    attempt.participantId !== participantId ||
    attempt.status !== "issued" ||
    isExpired(attempt.expiresAt, new Date())
  ) {
    return { status: 404, body: { ok: false, reason: "no_live_attempt" } };
  }
  if (attempt.studyId !== studyId) {
    return { status: 404, body: { ok: false, reason: "wrong_study" } };
  }

  const study = await verify.getStudyById(attempt.studyId);
  if (!study) {
    return { status: 404, body: { ok: false, reason: "study_not_found" } };
  }

  const durationS = await guessThePriceServerDurationS(sub.token);
  // #121 STICKY arm seed (per-item namespaced inside buildBatteryCompletion): sticky
  // per participant on a repeat study, the token otherwise — computed from the SAME
  // (token, participant, study) the page render used.
  const armSeedValue = armSeed({
    token: sub.token,
    participantId,
    studyId,
    allowRepeat: study.allowRepeatParticipants ?? false,
  });
  const built = buildBatteryCompletion(
    spec,
    attempt.id,
    sub,
    durationS,
    study.hmacSecret,
    armSeedValue,
  );
  if ("error" in built) {
    return { status: 400, body: { ok: false, reason: built.error } };
  }

  const verified = await verifyCompletion(
    { rawBody: JSON.stringify(built.body), signature: built.signature },
    verify,
  );
  if (!verified.ok) {
    if (verified.flag) {
      await createCompletionRepo(database).flagFraud(
        verified.flag.attemptId,
        verified.flag.kind,
      );
    }
    return { status: 422, body: { ok: false, reason: verified.reason } };
  }

  const apply: ApplyCompletionDeps = {
    completion: createCompletionRepo(database),
    queue: new InMemoryQueue(),
  };
  const accounts: LedgerAccountIds = {
    cost: requireDevEnv("SENU_LEDGER_COST_ACCOUNT_ID"),
    payout: requireDevEnv("SENU_LEDGER_PAYOUT_ACCOUNT_ID"),
  };
  const basePaise =
    verified.normalized.basePaise ??
    BigInt(process.env.SENU_COMPLETION_PRICE_PAISE ?? "0");
  const bonusPaise =
    verified.normalized.bonusPaise ??
    BigInt(process.env.SENU_COMPLETION_BONUS_PAISE ?? "0");

  const result = await applyCompletion(
    {
      normalized: verified.normalized,
      basePaise,
      bonusPaise,
      bonusAutoRelease: shouldAutoReleaseBonus(verified.normalized),
      accounts,
    },
    apply,
  );
  if (result.duplicate) {
    return { status: 409, body: { ok: false, reason: "duplicate_completion" } };
  }

  try {
    await recordCompletionQualitySignals(
      {
        participantId: verified.normalized.participantId,
        studyId: verified.normalized.studyId,
        attemptId: verified.normalized.attemptId,
        completionId: result.completionId,
        durationS: verified.normalized.durationS,
      },
      {
        quality: createQualityStore(database),
        getStudyResponseTimeStats: (sid: string) =>
          verify.getStudyResponseTimeStats(sid),
        now: () => new Date(),
      },
    );
  } catch (err) {
    console.error("[game/submit:battery:db] quality emission failed (ignored):", err);
  }

  return {
    status: 200,
    body: {
      ok: true,
      arm: verified.normalized.arm,
      itemCount: spec.items.length,
      amountPaise: Number(basePaise),
      bonusPaise: Number(bonusPaise),
      bonusReleased: result.bonusReleased,
    },
  };
}

/** No-DB fixture battery submit (dev/CI): the in-memory simulator path. Mirrors
 * `submitGuessThePriceInMemory`. */
async function submitBatteryInMemory(
  sub: BatterySubmission,
  participantId: string,
  studyId: string,
): Promise<DevCompleteResult> {
  const spec = await resolveBatterySpec(studyId);
  if (!spec) {
    return { status: 404, body: { ok: false, reason: "unknown_study" } };
  }

  const attempt = devFindLiveAttempt(sub.token, participantId);
  if (!attempt) {
    return { status: 404, body: { ok: false, reason: "no_live_attempt" } };
  }
  if (attempt.studyId !== studyId) {
    return { status: 404, body: { ok: false, reason: "wrong_study" } };
  }
  const durationS = await guessThePriceServerDurationS(sub.token);
  // No-DB fixture: single-attempt, repeats off ⇒ seed IS the token (byte-identical).
  const armSeedValue = armSeed({
    token: sub.token,
    participantId,
    studyId,
    allowRepeat: false,
  });
  const built = buildBatteryCompletion(
    spec,
    attempt.id,
    sub,
    durationS,
    counterIntuitionBatteryHmacSecret(),
    armSeedValue,
  );
  if ("error" in built) {
    return { status: 400, body: { ok: false, reason: built.error } };
  }

  const verified = await verifyCompletion(
    { rawBody: JSON.stringify(built.body), signature: built.signature },
    devVerifyDeps(),
  );
  if (!verified.ok) {
    return { status: 422, body: { ok: false, reason: verified.reason } };
  }

  let result;
  try {
    result = devRecordSimulatedCompletion(verified.normalized, {
      bonusReleased: shouldAutoReleaseBonus(verified.normalized),
    });
  } catch (e) {
    if (e instanceof DuplicateSimulatedCompletionError) {
      return { status: 409, body: { ok: false, reason: "duplicate_completion" } };
    }
    throw e;
  }

  try {
    await recordCompletionQualitySignals(
      {
        participantId: verified.normalized.participantId,
        studyId: verified.normalized.studyId,
        attemptId: verified.normalized.attemptId,
        completionId: result.completionId,
        durationS: verified.normalized.durationS,
      },
      { ...devQualityDeps(), now: () => new Date() },
    );
  } catch (err) {
    console.error("[game/submit:battery] quality emission failed (ignored):", err);
  }

  return {
    status: 200,
    body: {
      ok: true,
      arm: verified.normalized.arm,
      itemCount: spec.items.length,
      amountPaise: Number(result.amountPaise),
      bonusPaise: Number(result.bonusPaise),
      bonusReleased: result.bonusReleased,
    },
  };
}

// ---------------------------------------------------------------------------
// Beat the Clock native runtime (epic #112)
//
// The spec-driven timed-deal game's SERVER edge — sibling of the GTP + battery
// runtimes above (which stay unchanged). The browser plays a persona →
// comprehension → 5-minute timed session flow, but EVERY trust decision is here:
//   • the ARM is assigned server-side, seeded by the attempt token, NEVER read from
//     the client — the same `assignArm` discipline; only the arm's PRESENTATION (the
//     resolved feed + timer style) crosses to the client, never its name/role;
//   • the HMAC SECRET is resolved from an env-var NAME and never leaves this
//     `server-only` module;
//   • the completion is built into the EXACT canonical body `verifyCompletion`
//     verifies, signed under the role-named arm, and recorded through the SAME
//     verify→apply→quality path as GTP, the battery, and `/api/complete`.
//
// SCOPE #112: the completion carries a MINIMAL flat payload (persona + arm + a
// single binary `converted` outcome) — the SAME flat path GTP uses. The
// choice-linked payout (#113) and the rich behavior export envelope (#114) are NOT
// here: the rich per-deal behavior (deals claimed, order, timing, ₹ earned) is
// captured CLIENT-SIDE in the runner state, never added to the signed payload — so
// this ticket leaks NO money-path / payout / completion-payload change.
// ---------------------------------------------------------------------------

/** The curated Beat the Clock deal pool — the template's trust root (the runtime
 * resolves the feed FROM the pool; the lever only re-orders/decorates it). Resolved
 * from the registered template so the pool is version-pinned in code. */
function beatTheClockDealPool(): readonly BtcDeal[] {
  const template = getGameTemplate(BEAT_THE_CLOCK_TEMPLATE_ID);
  const pool = template?.capabilities.beatTheClockDeals;
  if (!pool) {
    // Defensive: the registered template always declares its pool; a missing pool
    // means a misregistered template, which the runtime cannot drive.
    throw new Error(
      `beat_the_clock template "${BEAT_THE_CLOCK_TEMPLATE_ID}" declares no deal pool`,
    );
  }
  return pool;
}

/**
 * Resolve the `BeatTheClockSpec` the runtime renders for `studyId`. DB path: the
 * persisted CURRENT Beat-the-Clock spec (`study_specs.config` via
 * `studies.current_spec_id`), keyed by the UUID study id — what a #115 console
 * launch will write. No-DB dev/CI path: the fixture spec, but ONLY for the fixture
 * slug. Returns null when the study is unknown, has no bound spec, or its spec is
 * not a Beat-the-Clock template — so the runtime never renders a study it can't drive.
 */
export async function resolveBeatTheClockSpec(
  studyId: string,
): Promise<BeatTheClockSpec | null> {
  const database = db();
  if (database) {
    // DB path (epic #115): the persisted CURRENT Beat-the-Clock spec a console
    // launch wrote, re-validated against the template trust root on read. With a DB
    // attached, the fixture is intentionally NOT served (mirrors the GTP / battery
    // fixtures, so a dev fixture is never launchable in prod).
    const current =
      await createStudySpecRepo(database).getCurrentBeatTheClockSpec(studyId);
    if (!current || current.templateId !== BEAT_THE_CLOCK_TEMPLATE_ID) {
      return null;
    }
    return current.spec;
  }
  // No-DB dev/CI: only the fixture slug renders, from the fixture spec.
  if (studyId !== BEAT_THE_CLOCK_STUDY_ID) return null;
  return buildDefaultBeatTheClockSpec();
}

/** Is `studyId` a Beat-the-Clock study renderable by this runtime? Used by the game
 * PAGE + submit route to branch. */
export async function isBeatTheClockStudy(studyId: string): Promise<boolean> {
  return (await resolveBeatTheClockSpec(studyId)) !== null;
}

/** The session view the Beat-the-Clock PAGE hands the client: the SERVER-resolved
 * arm's PRESENTATION feed (sort + decoration over the arm-invariant pool) + timer
 * style + the session clock + display-only payout bounds. The arm NAME never crosses
 * to the client; the submit re-derives it. `lang` defaults to `en` (the
 * authoritative locale; `ta` is a draft fallback). */
export function beatTheClockView(
  spec: BeatTheClockSpec,
  token: string,
  lang: "en" | "ta" = "en",
): BeatTheClockSessionView {
  return beatTheClockSessionView(spec, beatTheClockDealPool(), token, lang);
}

/** Validate the client-submitted persona against the template's allow-lists.
 * Returns a clean covariate record, or null if any value is off-list/missing.
 * Mirrors `validateGuessThePricePersona`. */
export function validateBeatTheClockPersona(
  raw: unknown,
): BeatTheClockPersona | null {
  if (raw === null || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const out: BeatTheClockPersona = {};
  for (const [id, allow] of Object.entries(BEAT_THE_CLOCK_PERSONA_ALLOW)) {
    const v = obj[id];
    if (typeof v !== "string" || !allow.includes(v)) return null;
    out[id] = v;
  }
  return out;
}

/** The client-submitted outcome of one Beat-the-Clock play: the binary `converted`
 * outcome, the raw comprehension choice (graded server-side), and the deal ids the
 * participant CLAIMED. The claimed ids are the ONLY payout input the client supplies;
 * the server RE-DERIVES ₹ from them against the spec (#113) — it never trusts a
 * client amount. The full per-deal trace (order, timing) stays client-side (#114). */
export interface BeatTheClockSubmission {
  token: string;
  persona: BeatTheClockPersona;
  /** The primary outcome (conversion): did they clear the floor by engaging? */
  converted: boolean;
  /** The RAW comprehension choice — graded SERVER-SIDE (never trusted from client). */
  comprehensionChoice: string | null;
  /** The deal ids the participant reported claiming (UNTRUSTED). The server filters
   * to real claimable pool deals + de-dupes, then derives ₹ (choice-linked, #113).
   * Absent/empty ⇒ no valid claims ⇒ the guaranteed floor (cold-start trust). */
  claimedDealIds?: readonly string[];
}

/**
 * Build the signed completion body for a Beat-the-Clock submission AND compute the
 * CHOICE-LINKED, ARM-INVARIANT payout (#113).
 *
 *  - ARM: (re)assigned SERVER-SIDE from the spec + token — any client arm is ignored.
 *    It rides the payload for the EXPORT/analysis only, NEVER as a payout input.
 *  - ATTENTION: graded server-side. DURATION: the SERVER clock.
 *  - PAYOUT (`choicePaise`): SERVER-RE-DERIVED via `computeBeatTheClockPayout` from
 *    the participant's claimed deal ids + the spec's arm-INVARIANT deal pool values +
 *    bounds. The computation takes NO arm (arm-invariant by construction); it drops
 *    unknown / decoy / duplicate ids; it clamps to `[minPaise, maxPaise]` (floor
 *    guaranteed, cap hard). A client-sent AMOUNT is never read — only WHICH deals.
 *
 * The claimed ids ride the SIGNED payload too, so they are HMAC + checksum bound and
 * available to the #114 export. Returns the body+signature plus `choicePaise` — the
 * BASE payout the caller passes to `applyCompletion` (replacing the flat study price).
 */
function buildBeatTheClockCompletion(
  spec: BeatTheClockSpec,
  attemptId: string,
  sub: BeatTheClockSubmission,
  durationS: number,
  secret: string,
  /** #121 arm SEED (sticky per participant on a repeat study; the token otherwise).
   * The arm is presentation-only + arm-INVARIANT for payout (the firewall), so a
   * sticky arm changes only WHAT a repeat participant SEES, never their payout. */
  seed: string,
): {
  body: ReturnType<typeof buildCompletionBody>;
  signature: string;
  choicePaise: bigint;
} {
  const arm = assignBeatTheClockArm(spec, seed);
  const claimedDealIds = sub.claimedDealIds ?? [];
  // SERVER-SIDE RECOMPUTE — arm-invariant (takes NO arm), bounded, from the spec's
  // deal pool (the trust root), NEVER a client amount. The pool is version-pinned in
  // code (the registered template); the bounds come from the validated spec.
  // TIME BUDGET (anti-forgery): counted claims must fit the time the participant
  // ACTUALLY spent — the SERVER-measured `durationS` (from the durable play-start) —
  // capped at the session length. Using the server clock (not just the configured
  // session) closes the forgery where a participant waits only `minTimeS` then POSTs
  // a feasible-against-300s subset they never had time to complete: claims now have to
  // fit the seconds they were truly in-session. `durationS` is server-authoritative
  // (never client JSON); the cap keeps an over-long session from exceeding the design
  // budget. Both bounds are arm-invariant (no arm enters this).
  const timeBudgetS = Math.max(
    1,
    Math.min(spec.sessionDurationS, Math.floor(durationS)),
  );
  const payout = computeBeatTheClockPayout({
    claimedDealIds,
    pool: beatTheClockDealPool(),
    bounds: spec.payoutBounds,
    sessionDurationS: timeBudgetS,
  });
  const payload = buildBeatTheClockPayload({
    arm: arm.name,
    persona: sub.persona,
    converted: sub.converted,
    // The spec's FROZEN primary: the continuous `earnedPaise` is emitted only for a
    // spec pre-registered on it; a legacy `converted`-primary spec writes no
    // `earnedPaise`, so the export reflects the outcome that spec actually declared.
    primaryOutcome: spec.primaryOutcome,
    // Carry only the COUNTED (real, claimable, de-duplicated) ids — the exact set the
    // payout derives from — so the signed payload + the export reflect the truth.
    claimedDealIds: payout.countedDealIds,
    // The READ-ONLY choice audit for the #114 export (counted/dropped ids, raw vs
    // clamped paise, counted time, clamp flags) + the time budget it was computed
    // against. This records the payout module's ALREADY-COMPUTED result; it changes
    // nothing about `choicePaise` below (still `payout.payoutPaise`).
    payout: { ...payout, sessionDurationS: timeBudgetS },
  });
  const attention =
    sub.comprehensionChoice === BEAT_THE_CLOCK_COMPREHENSION.correctValue;
  const body = buildCompletionBody({
    attemptId,
    token: sub.token,
    arm: arm.name,
    payload,
    payloadChecksum: checksumPayload(payload),
    attention,
    durationS,
    nonce: randomUUID(),
  });
  return {
    body,
    signature: signPayload(secret, body),
    // The realized choice-linked base, as integer paise (a safe non-negative int by
    // construction — see computeBeatTheClockPayout / money.ts).
    choicePaise: BigInt(payout.payoutPaise),
  };
}

/**
 * Record a Beat-the-Clock completion through the REAL verify→apply→quality
 * authority — the SAME path GTP, the battery, and `/api/complete` use. DB-backed
 * (#115 path) or no-DB fixture (dev/CI). Common to both: find the CALLER's own live
 * attempt, scope it to the URL `studyId`, build + SIGN the canonical completion
 * server-side (arm re-assigned from the token; attention graded server-side;
 * duration the SERVER clock). The conversion outcome never changes the flat payout.
 */
export async function submitBeatTheClock(
  sub: BeatTheClockSubmission,
  participantId: string,
  studyId: string,
): Promise<DevCompleteResult> {
  const database = db();
  if (database) {
    return submitBeatTheClockWithDb(database, sub, participantId, studyId);
  }
  return submitBeatTheClockInMemory(sub, participantId, studyId);
}

/** DB-backed Beat-the-Clock submit (#115 path): real `study_specs` spec, durable
 * play-start, the real verify→apply→quality DB authority. Mirrors
 * `submitGuessThePriceWithDb`. */
async function submitBeatTheClockWithDb(
  database: NonNullable<ReturnType<typeof db>>,
  sub: BeatTheClockSubmission,
  participantId: string,
  studyId: string,
): Promise<DevCompleteResult> {
  const spec = await resolveBeatTheClockSpec(studyId);
  if (!spec) {
    return { status: 404, body: { ok: false, reason: "unknown_study" } };
  }

  // PRODUCTION: a missing HMAC ref is a HARD FAILURE (real payout path); the dev
  // fallback keeps the no-secret local loop runnable when NODE_ENV !== production.
  const resolveSecret = (ref: string): string => {
    const v = process.env[ref];
    if (v) return v;
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        `${ref} must be set in production (no insecure HMAC fallback on the payout path)`,
      );
    }
    return `senu-dev-secret::${ref}`;
  };
  const verify = createVerifyDeps(database, resolveSecret);

  const attempt = await verify.getAttemptByToken(sub.token);
  if (
    !attempt ||
    attempt.participantId !== participantId ||
    attempt.status !== "issued" ||
    isExpired(attempt.expiresAt, new Date())
  ) {
    return { status: 404, body: { ok: false, reason: "no_live_attempt" } };
  }
  if (attempt.studyId !== studyId) {
    return { status: 404, body: { ok: false, reason: "wrong_study" } };
  }

  const study = await verify.getStudyById(attempt.studyId);
  if (!study) {
    return { status: 404, body: { ok: false, reason: "study_not_found" } };
  }

  const durationS = await guessThePriceServerDurationS(sub.token);
  // #121 STICKY arm seed: per-participant on a repeat study, the token otherwise.
  const armSeedValue = armSeed({
    token: sub.token,
    participantId,
    studyId,
    allowRepeat: study.allowRepeatParticipants ?? false,
  });
  const { body, signature, choicePaise } = buildBeatTheClockCompletion(
    spec,
    attempt.id,
    sub,
    durationS,
    study.hmacSecret,
    armSeedValue,
  );

  const verified = await verifyCompletion(
    { rawBody: JSON.stringify(body), signature },
    verify,
  );
  if (!verified.ok) {
    if (verified.flag) {
      await createCompletionRepo(database).flagFraud(
        verified.flag.attemptId,
        verified.flag.kind,
      );
    }
    return { status: 422, body: { ok: false, reason: verified.reason } };
  }

  const apply: ApplyCompletionDeps = {
    completion: createCompletionRepo(database),
    queue: new InMemoryQueue(),
  };
  const accounts: LedgerAccountIds = {
    cost: requireDevEnv("SENU_LEDGER_COST_ACCOUNT_ID"),
    payout: requireDevEnv("SENU_LEDGER_PAYOUT_ACCOUNT_ID"),
  };
  // CHOICE-LINKED BASE (#113): the base payout is the SERVER-re-derived, arm-invariant
  // amount (clamp(Σ claimed deal values, bounds)) — NOT the flat study price. This is
  // Beat the Clock's opt-in payout mode; the study `pricePaise` is not used for the
  // base here. Idempotency is unchanged: `applyCompletion` keys the payout by the
  // completion token, so a replay re-uses the same recorded amount and never double-pays.
  const basePaise = choicePaise;
  // The EFFORT-BONUS leg + quality gate are UNTOUCHED (the choice-linked amount is
  // still subject to the same auto-release / withhold semantics — not bypassed).
  const bonusPaise =
    verified.normalized.bonusPaise ??
    BigInt(process.env.SENU_COMPLETION_BONUS_PAISE ?? "0");

  const result = await applyCompletion(
    {
      normalized: verified.normalized,
      basePaise,
      bonusPaise,
      bonusAutoRelease: shouldAutoReleaseBonus(verified.normalized),
      accounts,
    },
    apply,
  );
  if (result.duplicate) {
    return { status: 409, body: { ok: false, reason: "duplicate_completion" } };
  }

  try {
    await recordCompletionQualitySignals(
      {
        participantId: verified.normalized.participantId,
        studyId: verified.normalized.studyId,
        attemptId: verified.normalized.attemptId,
        completionId: result.completionId,
        durationS: verified.normalized.durationS,
      },
      {
        quality: createQualityStore(database),
        getStudyResponseTimeStats: (sid: string) =>
          verify.getStudyResponseTimeStats(sid),
        now: () => new Date(),
      },
    );
  } catch (err) {
    console.error("[game/submit:btc:db] quality emission failed (ignored):", err);
  }

  // BLINDING: the response does NOT echo the assigned arm — the participant must
  // never learn their condition, not even after completing (the arm is recorded
  // server-side in the signed completion, read only by the analysis, never the client).
  return {
    status: 200,
    body: {
      ok: true,
      converted: sub.converted,
      amountPaise: Number(basePaise),
      bonusPaise: Number(bonusPaise),
      bonusReleased: result.bonusReleased,
    },
  };
}

/** No-DB fixture Beat-the-Clock submit (dev/CI): the in-memory simulator path.
 * Mirrors `submitGuessThePriceInMemory`. */
async function submitBeatTheClockInMemory(
  sub: BeatTheClockSubmission,
  participantId: string,
  studyId: string,
): Promise<DevCompleteResult> {
  const spec = await resolveBeatTheClockSpec(studyId);
  if (!spec) {
    return { status: 404, body: { ok: false, reason: "unknown_study" } };
  }

  const attempt = devFindLiveAttempt(sub.token, participantId);
  if (!attempt) {
    return { status: 404, body: { ok: false, reason: "no_live_attempt" } };
  }
  if (attempt.studyId !== studyId) {
    return { status: 404, body: { ok: false, reason: "wrong_study" } };
  }
  const durationS = await guessThePriceServerDurationS(sub.token);
  // No-DB fixture: single-attempt, repeats off ⇒ seed IS the token (byte-identical).
  const armSeedValue = armSeed({
    token: sub.token,
    participantId,
    studyId,
    allowRepeat: false,
  });
  const { body, signature, choicePaise } = buildBeatTheClockCompletion(
    spec,
    attempt.id,
    sub,
    durationS,
    beatTheClockHmacSecret(),
    armSeedValue,
  );

  const verified = await verifyCompletion(
    { rawBody: JSON.stringify(body), signature },
    devVerifyDeps(),
  );
  if (!verified.ok) {
    return { status: 422, body: { ok: false, reason: verified.reason } };
  }

  // CHOICE-LINKED BASE (#113): record the SERVER-re-derived, arm-invariant amount as
  // the base (NOT the flat study price). Override the normalized base (which carries
  // the study's flat pricePaise) so the dev simulator pays the choice-linked figure,
  // matching the DB path. The bonus + quality gate are untouched.
  let result;
  try {
    result = devRecordSimulatedCompletion(
      { ...verified.normalized, basePaise: choicePaise },
      { bonusReleased: shouldAutoReleaseBonus(verified.normalized) },
    );
  } catch (e) {
    if (e instanceof DuplicateSimulatedCompletionError) {
      return { status: 409, body: { ok: false, reason: "duplicate_completion" } };
    }
    throw e;
  }

  try {
    await recordCompletionQualitySignals(
      {
        participantId: verified.normalized.participantId,
        studyId: verified.normalized.studyId,
        attemptId: verified.normalized.attemptId,
        completionId: result.completionId,
        durationS: verified.normalized.durationS,
      },
      { ...devQualityDeps(), now: () => new Date() },
    );
  } catch (err) {
    console.error("[game/submit:btc] quality emission failed (ignored):", err);
  }

  // BLINDING: the response does NOT echo the assigned arm (see the DB path above).
  return {
    status: 200,
    body: {
      ok: true,
      converted: sub.converted,
      amountPaise: Number(result.amountPaise),
      bonusPaise: Number(result.bonusPaise),
      bonusReleased: result.bonusReleased,
    },
  };
}

// --- Participant profile (read-only, privacy-safe) -----------------------
//
// The profile screen reads a SAFE projection of the participant row. NO raw PII
// ever leaves this seam: phone/UPI live only as one-way hashes (ARCHITECTURE.md
// A7) and the alert E.164 envelope is reversible — none of the three is ever
// returned. The alert opt-in is reduced to a plain boolean (`alertsOptIn`)
// derived from `alertPhoneE164Enc != null`, never the envelope itself.

/**
 * The privacy-safe shape the /api/profile route returns. It deliberately omits
 * `phoneHash`, `upiVpaHash`, and `alertPhoneE164Enc` — only `alertsOptIn` (a
 * boolean) reflects the alert state. Every demographic field may be null (the
 * UI renders gracefully). `createdAt` is the member-since timestamp.
 */
export interface ParticipantProfile {
  college: string | null;
  collegeType: string | null;
  year: number | null;
  city: string | null;
  lang: string | null;
  trustTier: string | null;
  admissionStatus: "admitted" | "waitlisted";
  /** Derived boolean — true iff the participant opted into WhatsApp alerts. */
  alertsOptIn: boolean;
  /** Member-since (ISO string). */
  createdAt: string;
}

/**
 * Read the signed-in participant's privacy-safe profile (DB-backed or in-memory
 * dev parity). Returns null when the participant id is unknown. The mapping is
 * MASKING by construction: it selects only the safe columns, derives
 * `alertsOptIn` from the envelope's presence, and never reads/returns any hash
 * or the encrypted alert number.
 */
export async function getParticipantProfile(
  participantId: string,
): Promise<ParticipantProfile | null> {
  const database = db();
  if (database) {
    // The masking-by-construction read lives in @senu/db (createProfileStore):
    // it selects only display-safe columns and derives `alertsOptIn` without ever
    // returning a hash or the alert envelope. Map its Date to the ISO wire string.
    const row = await createProfileStore(database).getParticipantProfile(
      participantId,
    );
    if (!row) return null;
    return { ...row, createdAt: row.createdAt.toISOString() };
  }

  // No-DB dev/CI path: read the same in-memory stores onboarding/admission write
  // to (mem.participants + mem.admissions + mem.alerts). trustTier isn't tracked
  // in memory (it's a DB-only column), so it reads null here.
  const p = mem.participants.get(participantId);
  if (!p) return null;
  const adm = mem.admissions.get(participantId);
  const alert = mem.alerts.get(participantId);
  return {
    college: p.college ?? null,
    collegeType: p.collegeType ?? null,
    year: p.year ?? null,
    city: p.city ?? null,
    lang: p.lang ?? null,
    trustTier: null,
    admissionStatus: adm?.status ?? "admitted",
    alertsOptIn: alert?.alertPhoneE164Enc != null,
    // Member-since = the REAL signup wall-clock, NOT adm.createdAt (which in
    // memory is the synthetic FIFO ordering clock ≈ epoch — it would render as
    // "31 Dec 1969"). Fall back to now only if the since map somehow lacks it.
    createdAt: (
      mem.participantSince.get(participantId) ??
      new Date()
    ).toISOString(),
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

/**
 * The quality store (DB-backed or the in-memory dev singleton). Used by the
 * task-list route to apply the §8 v0 targeting filter (#47). In dev/CI (no
 * DATABASE_URL) this returns the SAME `globalThis`-pinned in-memory store the dev
 * completion simulator writes through (`devQualityDeps`), so the filter reads the
 * observations the simulator just emitted — full dev parity with prod.
 */
export function qualityStore(): QualityStore {
  const d = db();
  if (d) return createQualityStore(d);
  if (!gq.__senuDevQualityStore) gq.__senuDevQualityStore = memQualityStore();
  return gq.__senuDevQualityStore;
}

export function onboardStore(): OnboardStore {
  const d = db();
  return d ? createOnboardStore(d) : memOnboardStore();
}

/** Issue #42: the admission gate store (DB-backed or in-memory dev parity). */
export function admissionStore(): AdmissionStore {
  const d = db();
  return d ? createAdmissionStore(d) : memAdmissionStore();
}

/** Build #8: the notification outbox store (DB-backed or in-memory dev parity). */
export function notificationStore(): NotificationStore {
  const d = db();
  return d ? createNotificationStore(d) : memNotificationStore();
}
