import { decryptPii } from "./crypto.js";
import type { NotificationProvider } from "./notification.js";

/**
 * Outbox fan-out + drain for opt-in WhatsApp "new study available" alerts
 * (build #8). Pure with respect to IO: storage is touched only through the
 * injected `NotificationStore`, the wire only through the injected
 * `NotificationProvider`, and decryption only through the injected key. The same
 * code runs under in-memory fakes in tests.
 *
 * DESIGN: a study fan-out inserts ONE `pending` outbox row per opted-in, eligible
 * participant (idempotent via the DB's unique (participant, study, channel)
 * index). A re-runnable drain RE-CHECKS eligibility at send time (opt-out may have
 * raced the queue), decrypts the contactable E.164 (AAD bound to the participant),
 * sends, and marks the row terminal. The decrypted number is NEVER logged.
 */

/** The Phase-1 alert channel + the template identifier recorded on the row. */
export const ALERT_CHANNEL = "whatsapp";
export const NEW_STUDY_ALERT_TEMPLATE = "new_study_available";

/** The AAD that binds a participant's encrypted alert phone to their row (#8). */
export function alertPhoneAad(participantId: string): string {
  return `participant-alert-phone:v1:${participantId}`;
}

/** A participant eligible to be alerted for a study (fan-out selection). */
export interface AlertEligibleParticipant {
  participantId: string;
}

/** A pending outbox row the drain processes. */
export interface PendingNotification {
  id: string;
  participantId: string;
  studyId: string;
  channel: string;
  template: string;
  /** The token minted for THIS claim (build #8 P0). Must be passed back to every
   * terminal mark so a stale claimant can't clobber a row another drain reclaimed. */
  claimToken: string;
}

/** The participant's current alert eligibility + encrypted phone (drain recheck). */
export interface AlertRecheck {
  /** Active alert consent = acceptedAt non-null AND withdrawnAt null. */
  hasActiveConsent: boolean;
  /** The encrypted contactable E.164, or null if opted out / never set. */
  alertPhoneE164Enc: string | null;
  /** The 18+ gate result (no sends for under-18, ever). */
  eighteenPlus: boolean;
}

/**
 * Storage seam for the notification outbox. `packages/db` provides a Drizzle-
 * backed impl; tests + the PWA dev fallback provide an in-memory one.
 */
export interface NotificationStore {
  /**
   * Select DISTINCT participants eligible to be alerted for a study: active alert
   * consent AND a non-null encrypted alert phone AND 18+. The fan-out inserts one
   * row per id; the unique index makes a re-trigger insert nothing new.
   */
  selectAlertEligibleParticipants(
    studyId: string,
  ): Promise<AlertEligibleParticipant[]>;
  /**
   * Insert ONE `pending` notification, idempotent on (participant, study,
   * channel). Returns whether a new row was created (false on the dedup no-op).
   */
  insertPendingNotification(input: {
    participantId: string;
    studyId: string;
    channel: string;
    template: string;
  }): Promise<{ created: boolean }>;
  /**
   * ATOMICALLY claim the next processable notification (build #8 P0). Transitions
   * exactly ONE row `pending → sending` (or reclaims a `sending` row whose
   * `claimedAt` is older than `leaseMs` — a crashed drain), stamping `claimedAt`,
   * and returns it. Concurrent drains must NEVER claim the same row (the DB impl
   * uses `FOR UPDATE SKIP LOCKED`). Returns null when nothing is claimable. This
   * replaces a list-then-mark flow, which could double-send and let a late
   * `markSent` resurrect a `cancelled` row.
   */
  claimNextPendingNotification(
    leaseMs: number,
  ): Promise<PendingNotification | null>;
  /**
   * Re-read the participant's CURRENT alert eligibility + encrypted phone at send
   * time (do NOT trust the queued state — opt-out may have raced).
   */
  getAlertRecheck(participantId: string): Promise<AlertRecheck | null>;
  /** Mark a CLAIMED (`sending`) notification `sent` (+sentAt). Conditional on the
   * row still being `sending` AND carrying THIS claim's token, so it can never
   * overwrite a `cancelled` row nor clobber a row another drain reclaimed. */
  markSent(notificationId: string, claimToken: string): Promise<void>;
  /** Mark a CLAIMED notification `failed`, record the error, bump attempts.
   * Conditional on `sending` AND the claim token. */
  markFailed(
    notificationId: string,
    claimToken: string,
    error: string,
  ): Promise<void>;
  /** Mark a CLAIMED notification `cancelled` (ineligible at send-time recheck).
   * Conditional on `sending` AND the claim token. */
  markCancelled(notificationId: string, claimToken: string): Promise<void>;
}

/**
 * How long a `sending` claim is honored before another drain may reclaim it (a
 * crashed/stuck drain). Generous vs a single send; the drain is operator-run, not
 * a high-frequency cron, so a 10-min lease is safe.
 *
 * INVARIANT (build #8 P0): the provider's per-send timeout
 * (`WHATSAPP_SEND_TIMEOUT_MS`, 30s) MUST stay well below this lease, so a send is
 * aborted long before its claim could expire — a reclaim can never race a still-
 * in-flight send. Belt-and-braces: every terminal mark is also gated on the
 * per-claim token, so even a reclaim can't let a stale drain clobber the row.
 */
export const NOTIFICATION_CLAIM_LEASE_MS = 10 * 60 * 1000;

export interface EnqueueResult {
  /** Eligible participants considered for fan-out. */
  eligible: number;
  /** New `pending` rows created this run (re-trigger ⇒ 0). */
  enqueued: number;
}

/**
 * FAN-OUT: enqueue a `pending` alert per opted-in, eligible participant for a
 * newly-created/activated study. Idempotent — a re-trigger inserts nothing new
 * (the unique index dedups), so this is safe to call again. Keep it OFF the
 * operator's critical path (the caller enqueues only; the drain does the sending).
 */
export async function enqueueNewStudyAlerts(
  studyId: string,
  store: NotificationStore,
): Promise<EnqueueResult> {
  const eligible = await store.selectAlertEligibleParticipants(studyId);
  let enqueued = 0;
  for (const p of eligible) {
    const { created } = await store.insertPendingNotification({
      participantId: p.participantId,
      studyId,
      channel: ALERT_CHANNEL,
      template: NEW_STUDY_ALERT_TEMPLATE,
    });
    if (created) enqueued += 1;
  }
  return { eligible: eligible.length, enqueued };
}

export interface DrainDeps {
  store: NotificationStore;
  provider: NotificationProvider;
  /** The 32-byte AES-256 PII key (resolvePiiKey at the edge). */
  key: Buffer;
  /** Resolve a study's participant-facing title for the alert body. */
  getStudyTitle(studyId: string): Promise<string | null>;
  /** Claim lease (ms) before a stuck `sending` row is reclaimable. Defaults to
   * `NOTIFICATION_CLAIM_LEASE_MS`. */
  leaseMs?: number;
}

export interface DrainResult {
  /** `pending` rows scanned this run. */
  scanned: number;
  sent: number;
  failed: number;
  /** Marked `cancelled` because the participant was ineligible at send time. */
  cancelled: number;
}

/**
 * DRAIN: process every `pending` notification. For each row we RE-CHECK at send
 * time that the participant STILL has active alert consent + a non-null encrypted
 * phone + is 18+ (we never trust the queued eligibility — an opt-out may have
 * raced). If ineligible ⇒ `cancelled` (no send). Otherwise decrypt the E.164
 * (AAD bound to the participant id), send via the provider, and mark `sent` or
 * `failed`. The decrypted phone is NEVER logged.
 */
export async function drainNotifications(
  deps: DrainDeps,
  limit = 100,
): Promise<DrainResult> {
  const result: DrainResult = { scanned: 0, sent: 0, failed: 0, cancelled: 0 };
  const leaseMs = deps.leaseMs ?? NOTIFICATION_CLAIM_LEASE_MS;

  // Claim ONE row at a time (atomic pending→sending) up to `limit`. The claim
  // guarantees no two drains process the same row, and every terminal mark below
  // is conditional on the row still being `sending` — so a withdrawal that
  // cancelled the row (only `pending` rows are cancellable) is never resurrected.
  for (let i = 0; i < limit; i += 1) {
    const row = await deps.store.claimNextPendingNotification(leaseMs);
    if (!row) break; // nothing left to process
    result.scanned += 1;

    // RE-CHECK eligibility at send time (opt-out / under-18 raced the queue,
    // before we claimed). A withdrawal that committed before this read flips the
    // row to `cancelled` here — no send.
    const recheck = await deps.store.getAlertRecheck(row.participantId);
    const eligible =
      recheck !== null &&
      recheck.hasActiveConsent &&
      recheck.eighteenPlus &&
      recheck.alertPhoneE164Enc !== null;

    if (!eligible) {
      await deps.store.markCancelled(row.id, row.claimToken);
      result.cancelled += 1;
      continue;
    }

    const studyTitle = await deps.getStudyTitle(row.studyId);
    if (studyTitle === null) {
      // The study vanished — can't render the alert; mark failed for retry/visibility.
      await deps.store.markFailed(row.id, row.claimToken, "study not found");
      result.failed += 1;
      continue;
    }

    // Decrypt the contactable number ONLY here, bound to the participant by AAD.
    // The plaintext stays in this local scope and is never logged.
    let toE164: string;
    try {
      toE164 = decryptPii(
        recheck.alertPhoneE164Enc as string,
        deps.key,
        alertPhoneAad(row.participantId),
      );
    } catch {
      // A non-decryptable envelope (wrong key / tampered / cross-row) — never
      // surface the ciphertext or the key; mark failed and move on.
      await deps.store.markFailed(
        row.id,
        row.claimToken,
        "alert phone decrypt failed",
      );
      result.failed += 1;
      continue;
    }

    const outcome = await deps.provider.sendNewStudyAlert({ toE164, studyTitle });
    if (outcome.ok) {
      await deps.store.markSent(row.id, row.claimToken);
      result.sent += 1;
    } else {
      await deps.store.markFailed(row.id, row.claimToken, outcome.error);
      result.failed += 1;
    }
  }

  return result;
}
