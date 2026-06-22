import type { AdmissionStatus } from "./admission.js";

/**
 * Operator-side admission control (issue #42). The console reads the waitlist +
 * the live settings, manually promotes a waitlisted participant, edits the cap,
 * and flips the auto-admit toggle. ONBOARDING ADMISSION ONLY — never payment.
 *
 * Manual promotion + the auto-admit drain are ATOMIC in the store (the promote
 * sets status `waitlisted → admitted` + stamps `admittedAt` in a transaction;
 * the drain promotes ALL currently-waitlisted rows in signup (FIFO) order inside
 * one transaction). Both are idempotent: re-promoting an already-admitted row is
 * a clean no-op.
 */

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export interface AdmissionSettings {
  participantCap: number;
  autoAdmitEnabled: boolean;
}

/** Bounds for the operator-set cap (a non-negative integer; 0 = admit nobody new). */
export const MIN_PARTICIPANT_CAP = 0;
export const MAX_PARTICIPANT_CAP = 1_000_000;

export type SettingsError = "invalid_cap";

export interface AdminAdmissionStore {
  /** Read the live settings (cap + auto-admit), with defaults when unset. */
  getSettings(): Promise<AdmissionSettings>;
  /** Persist a new cap. Pure write (no decision); the gate reads it live. */
  setParticipantCap(cap: number, now: Date): Promise<void>;
  /**
   * Set the auto-admit toggle. When turning it ON, the store ALSO drains the
   * waitlist ATOMICALLY: in ONE transaction it flips the flag AND promotes every
   * currently-`waitlisted` participant to `admitted` (FIFO by createdAt), stamping
   * `admittedAt = now`. Returns how many it drained (0 when turning OFF, or ON with
   * an empty waitlist). Idempotent — turning ON an already-ON/empty state drains 0.
   */
  setAutoAdmit(
    enabled: boolean,
    now: Date,
  ): Promise<{ drained: number }>;
  /** The current count of waitlisted participants. */
  countWaitlisted(): Promise<number>;
  /** The waitlist, FIFO (oldest signup first), masked for the operator view. */
  listWaitlist(limit?: number): Promise<WaitlistRow[]>;
  /**
   * ATOMICALLY promote ONE participant `waitlisted → admitted` + stamp
   * `admittedAt = now`, in a transaction. Returns `{ promoted: true }` on success,
   * `{ promoted: false, reason }` when the row is missing or already admitted
   * (idempotent — a double-promote is a harmless no-op).
   */
  promoteOne(
    participantId: string,
    now: Date,
  ): Promise<
    | { promoted: true }
    | { promoted: false; reason: "not_found" | "already_admitted" }
  >;
}

/** A masked waitlist entry for the operator console (no raw PII). */
export interface WaitlistRow {
  participantId: string;
  /** Masked phone (the store never exposes the raw number — only a hash exists). */
  maskedPhone: string;
  college: string | null;
  collegeType: string | null;
  city: string | null;
  /** Signup time — the FIFO key (the waitlist orders by this). */
  createdAt: Date;
  /** 1-based FIFO position in the waitlist. */
  position: number;
}

// ---------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------

export interface AdminAdmissionDeps {
  store: AdminAdmissionStore;
  now?: () => Date;
}

/** Read the live admission settings (cap + auto-admit) for the console. */
export async function getAdmissionSettings(
  deps: AdminAdmissionDeps,
): Promise<AdmissionSettings> {
  return deps.store.getSettings();
}

export type SetCapResult =
  | { ok: true; cap: number }
  | { ok: false; error: SettingsError };

/** Validate + persist a new admission cap (a non-negative integer in range). */
export async function setAdmissionCap(
  cap: number,
  deps: AdminAdmissionDeps,
): Promise<SetCapResult> {
  if (
    !Number.isInteger(cap) ||
    cap < MIN_PARTICIPANT_CAP ||
    cap > MAX_PARTICIPANT_CAP
  ) {
    return { ok: false, error: "invalid_cap" };
  }
  const now = deps.now?.() ?? new Date();
  await deps.store.setParticipantCap(cap, now);
  return { ok: true, cap };
}

/**
 * Set the auto-admit toggle. Turning it ON drains the existing waitlist
 * atomically (promote all waitlisted → admitted, FIFO). Returns the new flag +
 * how many were drained.
 */
export async function setAutoAdmit(
  enabled: boolean,
  deps: AdminAdmissionDeps,
): Promise<{ autoAdmitEnabled: boolean; drained: number }> {
  const now = deps.now?.() ?? new Date();
  const { drained } = await deps.store.setAutoAdmit(enabled, now);
  return { autoAdmitEnabled: enabled, drained };
}

/** The waitlist count + FIFO list for the console. */
export async function getWaitlist(
  deps: AdminAdmissionDeps,
  limit?: number,
): Promise<{ count: number; rows: WaitlistRow[] }> {
  const [count, rows] = await Promise.all([
    deps.store.countWaitlisted(),
    deps.store.listWaitlist(limit),
  ]);
  return { count, rows };
}

export type PromoteResult =
  | { ok: true; status: AdmissionStatus }
  | { ok: false; reason: "not_found" | "already_admitted" };

/**
 * Manually promote one waitlisted participant to admitted (the operator's
 * one-at-a-time concierge action). Atomic + idempotent in the store.
 */
export async function promoteWaitlisted(
  participantId: string,
  deps: AdminAdmissionDeps,
): Promise<PromoteResult> {
  const now = deps.now?.() ?? new Date();
  const result = await deps.store.promoteOne(participantId, now);
  if (result.promoted) return { ok: true, status: "admitted" };
  return { ok: false, reason: result.reason };
}
