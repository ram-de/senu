import { randomUUID } from "node:crypto";
import { and, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { NotificationStore } from "@senu/core";
import type { SenuDatabase } from "../client.js";
import { consents, notifications, participants, studies } from "../schema.js";

/**
 * Resolve a study's participant-facing title (build #8 drain — the alert body
 * parameter). Returns null when the study row is gone. Lives in the db layer so
 * app routes don't import drizzle directly.
 */
export async function getStudyTitle(
  db: SenuDatabase,
  studyId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ title: studies.title })
    .from(studies)
    .where(eq(studies.id, studyId))
    .limit(1);
  return row?.title ?? null;
}

/**
 * Drizzle-backed NotificationStore (build #8 — opt-in WhatsApp "new study" alert
 * outbox). The fan-out insert is idempotent via the unique (participant, study,
 * channel) index (`onConflictDoNothing`), so a re-trigger creates nothing new.
 * The drain reads `pending` rows + re-checks each participant's CURRENT alert
 * eligibility (consent + encrypted phone + 18+) at send time. The encrypted phone
 * is returned to the caller for decryption at the edge — this layer never decrypts
 * and never logs a number.
 *
 * "Active alert consent" = whatsapp_alerts_accepted_at non-null AND
 * whatsapp_alerts_withdrawn_at null. Eligibility also requires a non-null
 * alert_phone_e164_enc and the 18+ gate on the consent row.
 */
export function createNotificationStore(db: SenuDatabase): NotificationStore {
  return {
    async selectAlertEligibleParticipants(_studyId: string) {
      // DISTINCT participants who: have a non-null encrypted alert phone, an
      // active alert consent (accepted, not withdrawn), and are 18+. The studyId
      // is not a filter on eligibility itself (a study alerts every opted-in,
      // eligible participant) — dedup-per-study is the outbox unique index's job.
      const rows = await db
        .selectDistinct({ participantId: participants.id })
        .from(participants)
        .innerJoin(consents, eq(consents.participantId, participants.id))
        .where(
          and(
            isNotNull(participants.alertPhoneE164Enc),
            isNotNull(consents.whatsappAlertsAcceptedAt),
            isNull(consents.whatsappAlertsWithdrawnAt),
            eq(consents.eighteenPlus, true),
          ),
        );
      return rows.map((r) => ({ participantId: r.participantId }));
    },

    async insertPendingNotification(input) {
      const inserted = await db
        .insert(notifications)
        .values({
          participantId: input.participantId,
          studyId: input.studyId,
          channel: input.channel,
          template: input.template,
          // state defaults to 'pending'
        })
        .onConflictDoNothing({
          target: [
            notifications.participantId,
            notifications.studyId,
            notifications.channel,
          ],
        })
        .returning({ id: notifications.id });
      return { created: inserted.length > 0 };
    },

    async claimNextPendingNotification(leaseMs: number) {
      const cutoff = new Date(Date.now() - leaseMs);
      // A fresh token for THIS claim. Every terminal mark is conditional on it,
      // so a slow drain whose lease expired (and whose row another drain has since
      // reclaimed with a NEW token) can never clobber the new claimant (P0 fix-2).
      const claimToken = randomUUID();
      // Atomic single-row claim (build #8 P0). Inside one transaction: lock ONE
      // claimable row (pending, or a `sending` row whose lease expired — a crashed
      // drain) with FOR UPDATE SKIP LOCKED so concurrent drains never collide,
      // then flip it to `sending` + stamp `claimedAt` + the new token. The lock is
      // released on commit; `sending` + the token guard the row thereafter.
      return await db.transaction(async (tx) => {
        const [candidate] = await tx
          .select({ id: notifications.id })
          .from(notifications)
          .where(
            or(
              eq(notifications.state, "pending"),
              and(
                eq(notifications.state, "sending"),
                lt(notifications.claimedAt, cutoff),
              ),
            ),
          )
          .orderBy(notifications.createdAt)
          .limit(1)
          .for("update", { skipLocked: true });
        if (!candidate) return null;
        const [claimed] = await tx
          .update(notifications)
          .set({ state: "sending", claimedAt: new Date(), claimToken })
          .where(eq(notifications.id, candidate.id))
          .returning({
            id: notifications.id,
            participantId: notifications.participantId,
            studyId: notifications.studyId,
            channel: notifications.channel,
            template: notifications.template,
            claimToken: notifications.claimToken,
          });
        if (!claimed || claimed.claimToken === null) return null;
        return { ...claimed, claimToken: claimed.claimToken };
      });
    },

    async getAlertRecheck(participantId: string) {
      const [row] = await db
        .select({
          alertPhoneE164Enc: participants.alertPhoneE164Enc,
          acceptedAt: consents.whatsappAlertsAcceptedAt,
          withdrawnAt: consents.whatsappAlertsWithdrawnAt,
          eighteenPlus: consents.eighteenPlus,
        })
        .from(participants)
        .innerJoin(consents, eq(consents.participantId, participants.id))
        .where(eq(participants.id, participantId))
        .limit(1);
      if (!row) return null;
      return {
        hasActiveConsent: row.acceptedAt !== null && row.withdrawnAt === null,
        alertPhoneE164Enc: row.alertPhoneE164Enc,
        eighteenPlus: row.eighteenPlus,
      };
    },

    async markSent(notificationId: string, claimToken: string) {
      // Conditional on `sending` AND THIS claim's token (build #8 P0): a terminal
      // mark can only land on the row THIS drain currently holds — so it can never
      // resurrect a `cancelled` row nor clobber a row another drain reclaimed.
      await db
        .update(notifications)
        .set({ state: "sent", sentAt: new Date() })
        .where(
          and(
            eq(notifications.id, notificationId),
            eq(notifications.state, "sending"),
            eq(notifications.claimToken, claimToken),
          ),
        );
    },

    async markFailed(notificationId: string, claimToken: string, error: string) {
      // Bump attempts atomically (attempts = attempts + 1); record the error
      // string (never a phone number — see the provider's error formatting).
      // Conditional on `sending` AND the claim token (build #8 P0).
      await db
        .update(notifications)
        .set({
          state: "failed",
          lastError: error,
          attempts: sql`${notifications.attempts} + 1`,
        })
        .where(
          and(
            eq(notifications.id, notificationId),
            eq(notifications.state, "sending"),
            eq(notifications.claimToken, claimToken),
          ),
        );
    },

    async markCancelled(notificationId: string, claimToken: string) {
      // Conditional on `sending` AND the claim token (build #8 P0).
      await db
        .update(notifications)
        .set({ state: "cancelled" })
        .where(
          and(
            eq(notifications.id, notificationId),
            eq(notifications.state, "sending"),
            eq(notifications.claimToken, claimToken),
          ),
        );
    },
  };
}
