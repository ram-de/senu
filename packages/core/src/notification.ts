/**
 * Notification provider seam (build #8 — opt-in WhatsApp "new study" alerts).
 *
 * Mirrors the OTP seam (`otp.ts`): the interface lives here; `providers/
 * notification.ts` supplies the concrete Dev (mock, no-network) + WhatsApp (real,
 * dormant) providers and an env selector. The wire is reached ONLY through this
 * interface, so the fan-out/drain logic runs under an in-memory fake in tests and
 * never opens a socket.
 *
 * The alert is a DIFFERENT WhatsApp template from the OTP one (a marketing/utility
 * "new study available" template, separately approved by Meta). It carries the
 * participant's CONTACTABLE E.164 — decrypted at send time from the participant
 * row (A7 reversible column), never logged.
 */

/** Input to a "new study available" alert send. `toE164` is the +91… number. */
export interface NewStudyAlertInput {
  /** The contactable E.164 phone (decrypted at the edge — NEVER log it). */
  toE164: string;
  /** The participant-facing study title (the alert body parameter). */
  studyTitle: string;
}

/**
 * A send outcome. `ok:true` carries an optional provider reference (e.g. the Meta
 * message id) for reconciliation; `ok:false` carries a human-readable error
 * string (stored on the outbox row's `last_error`, never the phone number).
 */
export type NewStudyAlertResult =
  | { ok: true; providerRef?: string }
  | { ok: false; error: string };

/** The injected wire: send a "new study available" alert over a channel. */
export interface NotificationProvider {
  sendNewStudyAlert(input: NewStudyAlertInput): Promise<NewStudyAlertResult>;
}
