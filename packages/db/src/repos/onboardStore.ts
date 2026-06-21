import { eq } from "drizzle-orm";
import {
  DuplicateParticipantError,
  type CreateConsentInput,
  type CreateParticipantInput,
  type OnboardStore,
} from "@senu/core";
import type { SenuDatabase } from "../client.js";
import { consents, participants } from "../schema.js";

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

          await tx.insert(consents).values({
            participantId: row.id,
            version: consent.version,
            dpdpAcceptedAt: consent.dpdpAcceptedAt,
            ip: consent.ip,
            eighteenPlus: consent.eighteenPlus,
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
