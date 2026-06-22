import { and, eq } from "drizzle-orm";
import {
  DuplicateParticipantError,
  type CreateConsentInput,
  type CreateParticipantInput,
  type FinalizeUpiOutcome,
  type OnboardStore,
} from "@senu/core";
import type { SenuDatabase } from "../client.js";
import { consents, notifications, participants } from "../schema.js";

/** Postgres unique-violation SQLSTATE. */
const UNIQUE_VIOLATION = "23505";

function isUniqueViolation(err: unknown): err is { code: string; constraint?: string } {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === UNIQUE_VIOLATION
  );
}

/**
 * Drizzle-backed OnboardStore (ARCHITECTURE.md A7). Creates the participant +
 * consent rows in one transaction. A unique violation on phone_hash / upi_vpa_hash
 * is translated into a typed `DuplicateParticipantError` so the API returns 409,
 * not 500 (#8 — two participants can never share a VPA).
 */
export function createOnboardStore(db: SenuDatabase): OnboardStore {
  return {
    async getParticipantIdByPhoneHash(phoneHash: string) {
      const [row] = await db
        .select({ id: participants.id })
        .from(participants)
        .where(eq(participants.phoneHash, phoneHash))
        .limit(1);
      return row?.id ?? null;
    },

    async withdrawWhatsappAlerts({ participantId, withdrawnAt }) {
      return await db.transaction(async (tx) => {
        // 1. NULL the contactable encrypted phone — no future send can decrypt it.
        await tx
          .update(participants)
          .set({ alertPhoneE164Enc: null })
          .where(eq(participants.id, participantId));

        // 2. Mark the alert consent withdrawn + clear acceptedAt (audit: the
        //    withdrawnAt timestamp records the opt-out; acceptedAt going null
        //    flips the "active alert consent" predicate off).
        await tx
          .update(consents)
          .set({
            whatsappAlertsWithdrawnAt: withdrawnAt,
            whatsappAlertsAcceptedAt: null,
          })
          .where(eq(consents.participantId, participantId));

        // 3. Cancel any still-`pending` alerts for this participant so a racing
        //    drain never sends after opt-out (the drain also re-checks consent).
        const cancelled = await tx
          .update(notifications)
          .set({ state: "cancelled" })
          .where(
            and(
              eq(notifications.participantId, participantId),
              eq(notifications.state, "pending"),
            ),
          )
          .returning({ id: notifications.id });

        return { cancelledPending: cancelled.length };
      });
    },

    async finalizeUpi(input): Promise<FinalizeUpiOutcome> {
      try {
        return await db.transaction(async (tx) => {
          // Lock the participant row FOR UPDATE, then enforce the admitted
          // invariant at the DB boundary (defense-in-depth; the route already
          // gates on the session stage). Reading admission_status + upi_vpa_hash
          // under the lock makes the check + the subsequent write a single
          // serialized critical section, so a double-submit can't interleave.
          const [p] = await tx
            .select({
              admissionStatus: participants.admissionStatus,
              upiVpaHash: participants.upiVpaHash,
            })
            .from(participants)
            .where(eq(participants.id, input.participantId))
            .for("update");

          // No such participant → treat as not-admitted (nothing to finalize).
          if (!p || p.admissionStatus !== "admitted") {
            return { outcome: "not_admitted" as const };
          }
          // Already finalized (has a UPI): an idempotent re-submit. Return
          // success WITHOUT re-writing — never a misleading VPA conflict.
          if (p.upiVpaHash !== null) {
            return { outcome: "already_finalized" as const };
          }

          // Set the UPI VPA hash + (if opted in) the encrypted alert phone on the
          // already-created admitted participant row. The encryption closure runs
          // HERE so its AAD binds to the existing participant id (A7). The VPA
          // nullable-unique index makes a duplicate VPA a unique violation.
          const alertPhoneE164Enc = input.encryptAlertPhone
            ? input.encryptAlertPhone(input.participantId)
            : null;
          await tx
            .update(participants)
            .set({
              upiVpaHash: input.upiVpaHash,
              ...(alertPhoneE164Enc ? { alertPhoneE164Enc } : {}),
            })
            .where(eq(participants.id, input.participantId));

          await tx.insert(consents).values({
            participantId: input.participantId,
            version: input.version,
            dpdpAcceptedAt: input.dpdpAcceptedAt,
            ip: input.ip,
            eighteenPlus: input.eighteenPlus,
            whatsappAlertsAcceptedAt: input.whatsappAlertsAcceptedAt,
            whatsappAlertsConsentVersion: input.whatsappAlertsConsentVersion,
          });

          return { outcome: "finalized" as const };
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          // Distinguish a CONSENT duplicate (the one-per-participant consent
          // unique index) from a VPA (upi) duplicate, so the surfaced error is
          // accurate. A consent clash means this participant already finalized
          // (a concurrent double-submit that beat the FOR UPDATE read) → treat
          // it as the idempotent already-finalized outcome, NOT a VPA conflict.
          if (err.constraint?.includes("consent")) {
            return { outcome: "already_finalized" as const };
          }
          // Only the upi_vpa_hash unique index remains → a genuine VPA clash
          // with ANOTHER participant.
          throw new DuplicateParticipantError("vpa");
        }
        throw err;
      }
    },

    async createParticipantWithConsent(
      participant: CreateParticipantInput,
      consent: Omit<CreateConsentInput, "participantId">,
    ) {
      try {
        return await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(participants)
            .values({
              phoneHash: participant.phoneHash,
              upiVpaHash: participant.upiVpaHash,
              college: participant.college,
              collegeType: participant.collegeType,
              year: participant.year,
              city: participant.city,
              lang: participant.lang,
            })
            .returning({ id: participants.id });

          if (!row) throw new Error("participant insert returned no row");

          // Build #8: WhatsApp alert opt-in. The encryption closure runs HERE,
          // inside the same transaction, now that the participant id exists — so
          // the AES-256-GCM AAD binds to it. The store only ever sees the
          // resulting envelope, never the raw phone (A7). NULL when not opted in.
          const alertPhoneE164Enc = consent.encryptAlertPhone
            ? consent.encryptAlertPhone(row.id)
            : null;
          if (alertPhoneE164Enc) {
            await tx
              .update(participants)
              .set({ alertPhoneE164Enc })
              .where(eq(participants.id, row.id));
          }

          await tx.insert(consents).values({
            participantId: row.id,
            version: consent.version,
            dpdpAcceptedAt: consent.dpdpAcceptedAt,
            ip: consent.ip,
            eighteenPlus: consent.eighteenPlus,
            whatsappAlertsAcceptedAt: consent.whatsappAlertsAcceptedAt,
            whatsappAlertsConsentVersion: consent.whatsappAlertsConsentVersion,
          });

          return { participantId: row.id };
        });
      } catch (err) {
        if (isUniqueViolation(err)) {
          // Distinguish phone vs VPA by the violated constraint name when present.
          const field = err.constraint?.includes("upi") ? "vpa" : "phone";
          throw new DuplicateParticipantError(field);
        }
        throw err;
      }
    },
  };
}
