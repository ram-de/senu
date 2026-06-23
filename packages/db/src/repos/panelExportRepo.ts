import { eq } from "drizzle-orm";
import type { RawPanelRow, RawEnvelopeRow } from "@senu/core";
import type { SenuDatabase } from "../client.js";
import {
  attempts,
  completions,
  fraudFlags,
  participants,
} from "../schema.js";

/**
 * Read-side repository for the panel-layer export (build #9) and the
 * `senu.export.v1` envelope (the behavior-carrying superset).
 *
 * Both gather one row per COMPLETED participant-task for a study, joining
 * completions → attempts → participants → fraud_flags. This is the ONLY DB read
 * the export does; the anonymization (pseudonym, age-banding, small-cell
 * suppression, time coarsening) is the PURE `@senu/core` transform this feeds.
 *
 * MINIMIZATION (A7): the PANEL SELECT (`listRawPanelRows`) deliberately pulls NO
 * raw PII and — critically — NO `completions.rawPayload`. It does NOT select
 * `participants.phoneHash`, `upiVpaHash`, `alertPhoneE164Enc`, the raw
 * `participants.college` name, `consents.ip`, the one-time `attempts.token` /
 * `completions.token`, or `deviceFingerprint`. Only bucketable demographics +
 * behavioral/quality signals cross out. The `participantId` is carried solely so
 * the core transform can derive the non-reversible pseudonym, then dropped.
 *
 * The ENVELOPE SELECT (`listRawEnvelopeRows`) is the ONE read allowed to project
 * `completions.rawPayload` — and only because it is immediately handed to the
 * core `sanitizeBehavior`, which projects it onto a DECLARED behavior schema
 * (allowlist) and never emits the raw jsonb. It still pulls NO PII/secret column.
 *
 * NOTE on demographics: `participants` has `collegeType` and `city` (region
 * bucket) but NO age/DOB column in Phase-1 — so `ageYears` is always null here
 * and the core banding emits `unknown` for age (honest: we never fabricate one).
 */

export interface PanelExportRepo {
  /** Raw completed participant-task rows for a study (panel export, #9). */
  listRawPanelRows(studyId: string): Promise<RawPanelRow[]>;
  /**
   * Raw rows for the `senu.export.v1` envelope — the panel projection PLUS each
   * completion's `rawPayload` and the `behaviorSchemaId` to project it through.
   * The raw payload is consumed by the core `sanitizeBehavior` and never emitted.
   */
  listRawEnvelopeRows(
    studyId: string,
    behaviorSchemaId: string,
  ): Promise<RawEnvelopeRow[]>;
}

/**
 * Distinct fraud-flag kinds per attempt for a study's completions. Keyed by
 * attempt; a completion can have 0..n. Shared by both reads; pulls only the
 * attempt id + kind (no PII). Skipped entirely when the study has no rows.
 */
async function loadFraudKindsByAttempt(
  db: SenuDatabase,
  studyId: string,
  hasRows: boolean,
): Promise<Map<string, Set<string>>> {
  const byAttempt = new Map<string, Set<string>>();
  if (!hasRows) return byAttempt;
  const flags = await db
    .select({ attemptId: fraudFlags.attemptId, kind: fraudFlags.kind })
    .from(fraudFlags)
    .innerJoin(attempts, eq(fraudFlags.attemptId, attempts.id))
    .where(eq(attempts.studyId, studyId));
  for (const f of flags) {
    const set = byAttempt.get(f.attemptId) ?? new Set<string>();
    set.add(f.kind);
    byAttempt.set(f.attemptId, set);
  }
  return byAttempt;
}

export function createPanelExportRepo(db: SenuDatabase): PanelExportRepo {
  return {
    async listRawPanelRows(studyId: string): Promise<RawPanelRow[]> {
      // One row per completion, joined to its attempt (for attemptId) and the
      // participant's bucketable demographics. MINIMIZED — no rawPayload, no PII.
      const rows = await db
        .select({
          participantId: completions.participantId,
          studyId: completions.studyId,
          attemptId: completions.attemptId,
          collegeType: participants.collegeType,
          region: participants.city,
          arm: completions.arm,
          attentionPass: completions.attentionPass,
          durationS: completions.durationS,
          verifiedAt: completions.verifiedAt,
        })
        .from(completions)
        .innerJoin(attempts, eq(completions.attemptId, attempts.id))
        .innerJoin(participants, eq(completions.participantId, participants.id))
        .where(eq(completions.studyId, studyId));

      const fraudByAttempt = await loadFraudKindsByAttempt(
        db,
        studyId,
        rows.length > 0,
      );

      return rows.map((r): RawPanelRow => {
        const kinds = Array.from(fraudByAttempt.get(r.attemptId) ?? []);
        return {
          participantId: r.participantId,
          studyId: r.studyId,
          attemptId: r.attemptId,
          collegeType: r.collegeType,
          region: r.region,
          ageYears: null,
          arm: r.arm,
          attentionPass: r.attentionPass,
          durationS: r.durationS,
          tooFast: kinds.includes("too_fast"),
          fraudKinds: kinds,
          verifiedAt: r.verifiedAt,
        };
      });
    },

    async listRawEnvelopeRows(
      studyId: string,
      behaviorSchemaId: string,
    ): Promise<RawEnvelopeRow[]> {
      // The panel projection PLUS `completions.rawPayload`. rawPayload is the
      // ONLY addition vs the panel read, and it leaves this layer only to be
      // projected onto a declared schema by `sanitizeBehavior` (never emitted
      // raw). Still NO phone/VPA/enc-phone/token/raw-college/device column.
      const rows = await db
        .select({
          participantId: completions.participantId,
          studyId: completions.studyId,
          attemptId: completions.attemptId,
          collegeType: participants.collegeType,
          region: participants.city,
          arm: completions.arm,
          attentionPass: completions.attentionPass,
          durationS: completions.durationS,
          verifiedAt: completions.verifiedAt,
          rawPayload: completions.rawPayload,
        })
        .from(completions)
        .innerJoin(attempts, eq(completions.attemptId, attempts.id))
        .innerJoin(participants, eq(completions.participantId, participants.id))
        .where(eq(completions.studyId, studyId));

      const fraudByAttempt = await loadFraudKindsByAttempt(
        db,
        studyId,
        rows.length > 0,
      );

      return rows.map((r): RawEnvelopeRow => {
        const kinds = Array.from(fraudByAttempt.get(r.attemptId) ?? []);
        return {
          participantId: r.participantId,
          studyId: r.studyId,
          attemptId: r.attemptId,
          collegeType: r.collegeType,
          region: r.region,
          ageYears: null,
          arm: r.arm,
          attentionPass: r.attentionPass,
          durationS: r.durationS,
          tooFast: kinds.includes("too_fast"),
          fraudKinds: kinds,
          verifiedAt: r.verifiedAt,
          behaviorSchemaId,
          rawPayload: r.rawPayload,
        };
      });
    },
  };
}
