import { eq } from "drizzle-orm";
import type { RawPanelRow } from "@senu/core";
import type { SenuDatabase } from "../client.js";
import {
  attempts,
  completions,
  fraudFlags,
  participants,
} from "../schema.js";

/**
 * Read-side repository for the panel-layer export (build #9).
 *
 * Gathers one `RawPanelRow` per COMPLETED participant-task for a study, joining
 * completions → attempts → participants → fraud_flags. This is the ONLY DB read
 * the export does; the anonymization (pseudonym, age-banding, small-cell
 * suppression, time coarsening, CSV) is the PURE `@senu/core` transform
 * `buildPanelExport`, which this repo feeds.
 *
 * MINIMIZATION (A7): the SELECT deliberately pulls NO raw PII. It does NOT select
 * `participants.phoneHash`, `upiVpaHash`, `alertPhoneE164Enc`, the raw
 * `participants.college` name, `consents.ip`, the one-time `attempts.token` /
 * `completions.token` (a payout secret), or `completions.rawPayload` /
 * `deviceFingerprint`. Only bucketable demographics + behavioral/quality signals
 * cross out. The `participantId` is carried solely so the core transform can
 * derive the non-reversible pseudonym, after which it is dropped.
 *
 * NOTE on demographics actually present in Phase-1 schema: `participants` has
 * `collegeType` and `city` (used as the region bucket) but NO age/DOB column —
 * so `ageYears` is always null here and the core banding emits `unknown` for age
 * (honest: we never fabricate an age). When an age column is added later, set
 * `ageYears` here and k-anonymity covers it automatically.
 */

export interface PanelExportRepo {
  /** Raw completed participant-task rows for a study (newest verify first). */
  listRawPanelRows(studyId: string): Promise<RawPanelRow[]>;
}

export function createPanelExportRepo(db: SenuDatabase): PanelExportRepo {
  return {
    async listRawPanelRows(studyId: string): Promise<RawPanelRow[]> {
      // One row per completion, joined to its attempt (for attemptId) and the
      // participant's bucketable demographics. Fraud flags are keyed by attempt
      // and fetched separately, then folded in (a completion can have 0..n).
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
        .innerJoin(
          participants,
          eq(completions.participantId, participants.id),
        )
        .where(eq(completions.studyId, studyId));

      // Distinct fraud-flag kinds per attempt for this study's completions.
      const attemptIds = rows.map((r) => r.attemptId);
      const fraudByAttempt = new Map<string, Set<string>>();
      if (attemptIds.length > 0) {
        const flags = await db
          .select({
            attemptId: fraudFlags.attemptId,
            kind: fraudFlags.kind,
          })
          .from(fraudFlags)
          .innerJoin(attempts, eq(fraudFlags.attemptId, attempts.id))
          .where(eq(attempts.studyId, studyId));
        for (const f of flags) {
          const set = fraudByAttempt.get(f.attemptId) ?? new Set<string>();
          set.add(f.kind);
          fraudByAttempt.set(f.attemptId, set);
        }
      }

      return rows.map((r): RawPanelRow => {
        const kinds = Array.from(fraudByAttempt.get(r.attemptId) ?? []);
        return {
          participantId: r.participantId,
          studyId: r.studyId,
          attemptId: r.attemptId,
          collegeType: r.collegeType,
          region: r.region,
          // No age/DOB column in the Phase-1 participants table (see file docs).
          ageYears: null,
          arm: r.arm,
          attentionPass: r.attentionPass,
          durationS: r.durationS,
          // A `too_fast` fraud flag is the quality "too fast" signal.
          tooFast: kinds.includes("too_fast"),
          fraudKinds: kinds,
          verifiedAt: r.verifiedAt,
        };
      });
    },
  };
}
