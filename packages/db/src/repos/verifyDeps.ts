import { and, eq, isNotNull } from "drizzle-orm";
import type { VerifyCompletionDeps } from "@senu/core";
import type { SenuDatabase } from "../client.js";
import { attempts, completions, participants, studies } from "../schema.js";

/**
 * Resolve a study's HMAC secret material from its `hmac_secret_ref`. In Phase 1
 * this reads an env var named by the ref (e.g. ref `SPLIT_THE_LOOT_HMAC` →
 * `process.env.SPLIT_THE_LOOT_HMAC`); a secrets manager can replace it later.
 */
export type SecretResolver = (hmacSecretRef: string) => string;

const envSecretResolver: SecretResolver = (ref) => {
  const secret = process.env[ref];
  if (!secret) throw new Error(`HMAC secret not found for ref "${ref}"`);
  return secret;
};

/**
 * Drizzle-backed VerifyCompletionDeps. Device/phone/VPA "seen" lookups join
 * completions to attempts/participants for the same study, excluding nothing —
 * any prior verified completion by a matching identity counts as a dup (#8).
 */
export function createVerifyDeps(
  db: SenuDatabase,
  resolveSecret: SecretResolver = envSecretResolver,
): VerifyCompletionDeps {
  return {
    async getStudyById(studyId) {
      const [row] = await db
        .select()
        .from(studies)
        .where(eq(studies.id, studyId));
      if (!row) return null;
      return {
        id: row.id,
        mode: row.mode,
        armField: row.armField,
        armValues: row.armValues ?? null,
        minTimeS: row.minTimeS,
        hmacSecret: resolveSecret(row.hmacSecretRef),
      };
    },

    async getAttemptByToken(token) {
      const [row] = await db
        .select()
        .from(attempts)
        .where(eq(attempts.token, token));
      if (!row) return null;
      return {
        id: row.id,
        participantId: row.participantId,
        studyId: row.studyId,
        token: row.token,
        arm: row.arm,
        status: row.status,
        expiresAt: row.expiresAt,
      };
    },

    async getCompletionByAttemptId(attemptId) {
      const [row] = await db
        .select({ id: completions.id, attemptId: completions.attemptId })
        .from(completions)
        .where(eq(completions.attemptId, attemptId));
      if (!row) return null;
      // token isn't stored on completions; callers of this guard only need
      // existence + ids, so synthesize an empty token marker.
      return { id: row.id, attemptId: row.attemptId, token: "" };
    },

    async hasCompletionForParticipantStudy(participantId, studyId) {
      const [row] = await db
        .select({ id: completions.id })
        .from(completions)
        .innerJoin(attempts, eq(completions.attemptId, attempts.id))
        .where(
          and(
            eq(attempts.participantId, participantId),
            eq(attempts.studyId, studyId),
          ),
        )
        .limit(1);
      return Boolean(row);
    },

    async isDeviceSeen(deviceFingerprint, studyId) {
      // Device fingerprint is not persisted on completions in Phase 1; this is a
      // wiring point. Until a device column exists it always reports unseen.
      void deviceFingerprint;
      void studyId;
      return false;
    },

    async isPhoneSeen(phoneHash, studyId) {
      const [row] = await db
        .select({ id: completions.id })
        .from(completions)
        .innerJoin(attempts, eq(completions.attemptId, attempts.id))
        .innerJoin(participants, eq(attempts.participantId, participants.id))
        .where(
          and(
            eq(participants.phoneHash, phoneHash),
            eq(attempts.studyId, studyId),
          ),
        )
        .limit(1);
      return Boolean(row);
    },

    async isVpaSeen(vpaHash, studyId) {
      const [row] = await db
        .select({ id: completions.id })
        .from(completions)
        .innerJoin(attempts, eq(completions.attemptId, attempts.id))
        .innerJoin(participants, eq(attempts.participantId, participants.id))
        .where(
          and(
            eq(participants.upiVpaHash, vpaHash),
            eq(attempts.studyId, studyId),
            isNotNull(participants.upiVpaHash),
          ),
        )
        .limit(1);
      return Boolean(row);
    },

    async getParticipantHashes(participantId) {
      const [row] = await db
        .select({
          phoneHash: participants.phoneHash,
          vpaHash: participants.upiVpaHash,
        })
        .from(participants)
        .where(eq(participants.id, participantId));
      if (!row) return null;
      return { phoneHash: row.phoneHash, vpaHash: row.vpaHash };
    },
  };
}
