import { eq } from "drizzle-orm";
import type { SenuDatabase } from "../client.js";
import { participants } from "../schema.js";

/**
 * The privacy-safe participant profile (the read behind the PWA Profile screen).
 *
 * MASKING BY CONSTRUCTION: the query selects ONLY these display-safe columns —
 * the salted `phone_hash` / `upi_vpa_hash` (A7) and the raw alert envelope are
 * never read, so a downstream mapping bug cannot leak them. `alertsOptIn` is
 * DERIVED from the alert envelope's presence; the envelope value itself is read
 * locally and discarded, never returned.
 */
export interface ParticipantProfileRow {
  college: string | null;
  collegeType: string | null;
  year: number | null;
  city: string | null;
  lang: string | null;
  trustTier: string | null;
  admissionStatus: "admitted" | "waitlisted";
  /** Derived — true iff the participant opted into WhatsApp study alerts (#8). */
  alertsOptIn: boolean;
  /** Member-since. */
  createdAt: Date;
}

export interface ProfileStore {
  getParticipantProfile(
    participantId: string,
  ): Promise<ParticipantProfileRow | null>;
}

/** Drizzle-backed read of the participant's display-safe profile. */
export function createProfileStore(db: SenuDatabase): ProfileStore {
  return {
    async getParticipantProfile(participantId) {
      const [row] = await db
        .select({
          college: participants.college,
          collegeType: participants.collegeType,
          year: participants.year,
          city: participants.city,
          lang: participants.lang,
          trustTier: participants.trustTier,
          admissionStatus: participants.admissionStatus,
          // Read locally to derive the boolean; NEVER returned.
          alertPhoneE164Enc: participants.alertPhoneE164Enc,
          createdAt: participants.createdAt,
        })
        .from(participants)
        .where(eq(participants.id, participantId));
      if (!row) return null;
      const { alertPhoneE164Enc, ...safe } = row;
      return { ...safe, alertsOptIn: alertPhoneE164Enc != null };
    },
  };
}
