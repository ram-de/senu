import { and, eq, isNotNull, sql } from "drizzle-orm";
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
        // Build #7: per-study economics flow through verify so the completion
        // pays the STUDY's base + bonus, not a global env amount.
        pricePaise: row.pricePaise,
        bonusPaise: row.bonusPaise,
        // #121: the repeat flag drives both verifyCompletion's per-study identity
        // dedup skip AND the completion-row denormalization (the partial unique index).
        allowRepeatParticipants: row.allowRepeatParticipants,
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
      // P1-4: device_fingerprint is now denormalized onto completions, so this
      // is a real lookup — any prior verified completion in this study with a
      // matching fingerprint counts as a device dup (#8). An empty/falsy
      // fingerprint is treated as unseen (callers already skip those).
      if (!deviceFingerprint) return false;
      const [row] = await db
        .select({ id: completions.id })
        .from(completions)
        .where(
          and(
            eq(completions.deviceFingerprint, deviceFingerprint),
            eq(completions.studyId, studyId),
          ),
        )
        .limit(1);
      return Boolean(row);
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

    async getPriorArmForParticipantStudy(participantId, studyId) {
      // #121: the arm of ANY prior completion by this participant for this study (the
      // sticky-arm anchor). Earliest wins — order by verifiedAt so the FIRST recorded
      // arm is authoritative; all later repeats must match it. Null when none exists
      // (the first attempt — no constraint yet). Only called for repeat experiments.
      const [row] = await db
        .select({ arm: completions.arm, verifiedAt: completions.verifiedAt })
        .from(completions)
        .where(
          and(
            eq(completions.participantId, participantId),
            eq(completions.studyId, studyId),
          ),
        )
        .orderBy(completions.verifiedAt)
        .limit(1);
      return row?.arm ?? null;
    },

    async getStudyResponseTimeStats(studyId) {
      // SQL aggregate over THIS study's completions — they ARE its distribution
      // of legitimate response times (rejected attempts never create a row), so
      // no filtering is needed (#45). `stddev_samp` is the SAMPLE stddev (NULL
      // for <2 rows / zero variance → coalesced to 0, which the pure helper
      // treats as "never flag"). avg is NULL on an empty study → coalesced to 0.
      const [row] = await db
        .select({
          count: sql<number>`count(*)::int`,
          mean: sql<number>`coalesce(avg(${completions.durationS}), 0)::float8`,
          stddev: sql<number>`coalesce(stddev_samp(${completions.durationS}), 0)::float8`,
        })
        .from(completions)
        .where(eq(completions.studyId, studyId));
      return {
        count: row?.count ?? 0,
        mean: row?.mean ?? 0,
        stddev: row?.stddev ?? 0,
      };
    },
  };
}
