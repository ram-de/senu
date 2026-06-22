import { and, asc, desc, eq, sql } from "drizzle-orm";
import type {
  AppendQualityObservationInput,
  QualityDimension,
  QualityObservation,
  QualityProfile,
  QualityStore,
  StudyTargetingSpec,
  UpsertQualityProfileInput,
  UpsertStudyTargetingSpecInput,
} from "@senu/core";
import type { SenuDatabase } from "../client.js";
import {
  type ParticipantQualityProfile,
  type QualityObservationRow,
  type StudyTargetingSpecRow,
  participantQualityProfiles,
  qualityObservations,
  studyTargetingSpecs,
} from "../schema.js";

/**
 * Drizzle-backed QualityStore (issue #43, epic #48). Implements the read/write
 * seam from `@senu/core` against the three quality tables. Mirrors the admission
 * store's shape: domain types live in core, this is the IO implementation.
 *
 * SCHEMA-ONLY FOUNDATION: no live code path calls this yet (#44/#46 wire it).
 *  - `upsertProfile` conflicts on (participant_id, dimension) → UPDATE in place.
 *  - `appendObservation` is a PLAIN INSERT — the log is append-only (never
 *    updated/deleted in the normal flow; the DPDP explanation substrate).
 *  - `upsertTargetingSpec` conflicts on (study_id, spec_version).
 *  - `getLatestTargetingSpec` reads the highest spec_version for a study.
 */

function toProfile(row: ParticipantQualityProfile): QualityProfile {
  return {
    participantId: row.participantId,
    dimension: row.dimension,
    mean: row.mean,
    confidence: row.confidence,
    alpha: row.alpha,
    beta: row.beta,
    traitMean: row.traitMean,
    recentMean: row.recentMean,
    lastObservedAt: row.lastObservedAt,
    sourceMix: (row.sourceMix ?? {}) as Record<string, unknown>,
  };
}

function toObservation(row: QualityObservationRow): QualityObservation {
  return {
    id: row.id,
    participantId: row.participantId,
    studyId: row.studyId,
    attemptId: row.attemptId,
    completionId: row.completionId,
    dimension: row.dimension,
    signalKind: row.signalKind,
    value: row.value,
    weight: row.weight,
    observedAt: row.observedAt,
    metadata: (row.metadata ?? {}) as Record<string, unknown>,
  };
}

function toSpec(row: StudyTargetingSpecRow): StudyTargetingSpec {
  return {
    id: row.id,
    studyId: row.studyId,
    specVersion: row.specVersion,
    qualityWeights: (row.quality_weights ?? {}) as Record<string, unknown>,
    minimums: (row.minimums ?? {}) as Record<string, unknown>,
    quotas: (row.quotas ?? {}) as Record<string, unknown>,
    explorationRate: row.explorationRate,
    createdAt: row.createdAt,
  };
}

export function createQualityStore(db: SenuDatabase): QualityStore {
  return {
    async transaction<T>(fn: (tx: QualityStore) => Promise<T>): Promise<T> {
      // Open ONE real Postgres transaction and run `fn` against a store bound to
      // the tx handle, so every write inside `fn` (append + upsert) commits or
      // rolls back together (#46). Mirrors the completion/ledger store pattern.
      return db.transaction(async (txDb) =>
        fn(createQualityStore(txDb as unknown as SenuDatabase)),
      );
    },

    async lockProfile(
      participantId: string,
      dimension: QualityDimension,
    ): Promise<void> {
      // Transaction-scoped advisory lock keyed on a stable text hash of the
      // (participant, dimension) pair. `pg_advisory_xact_lock` auto-releases at
      // commit/rollback, so concurrent emits for the SAME key serialize without
      // needing an existing profile row to lock (#46). MUST run inside `transaction`.
      const key = `quality:${participantId}:${dimension}`;
      await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
    },

    async getProfile(
      participantId: string,
      dimension: QualityDimension,
    ): Promise<QualityProfile | null> {
      const [row] = await db
        .select()
        .from(participantQualityProfiles)
        .where(
          and(
            eq(participantQualityProfiles.participantId, participantId),
            eq(participantQualityProfiles.dimension, dimension),
          ),
        )
        .limit(1);
      return row ? toProfile(row) : null;
    },

    async listProfiles(participantId: string): Promise<QualityProfile[]> {
      const rows = await db
        .select()
        .from(participantQualityProfiles)
        .where(eq(participantQualityProfiles.participantId, participantId))
        .orderBy(asc(participantQualityProfiles.dimension));
      return rows.map(toProfile);
    },

    async upsertProfile(
      input: UpsertQualityProfileInput,
    ): Promise<QualityProfile> {
      // The mutable posterior fields written on both insert and update — so a
      // re-upsert on the (participant, dimension) key updates in place.
      const set = {
        mean: input.mean,
        confidence: input.confidence,
        alpha: input.alpha,
        beta: input.beta,
        traitMean: input.traitMean ?? null,
        recentMean: input.recentMean ?? null,
        lastObservedAt: input.lastObservedAt ?? null,
        sourceMix: input.sourceMix ?? {},
        updatedAt: new Date(),
      };
      const [row] = await db
        .insert(participantQualityProfiles)
        .values({
          participantId: input.participantId,
          dimension: input.dimension,
          ...set,
        })
        .onConflictDoUpdate({
          target: [
            participantQualityProfiles.participantId,
            participantQualityProfiles.dimension,
          ],
          set,
        })
        .returning();
      if (!row) throw new Error("upsertProfile returned no row");
      return toProfile(row);
    },

    async appendObservation(
      input: AppendQualityObservationInput,
    ): Promise<QualityObservation> {
      const [row] = await db
        .insert(qualityObservations)
        .values({
          participantId: input.participantId,
          studyId: input.studyId ?? null,
          attemptId: input.attemptId ?? null,
          completionId: input.completionId ?? null,
          dimension: input.dimension,
          signalKind: input.signalKind,
          value: input.value,
          weight: input.weight,
          ...(input.observedAt ? { observedAt: input.observedAt } : {}),
          metadata: input.metadata ?? {},
        })
        .returning();
      if (!row) throw new Error("appendObservation returned no row");
      return toObservation(row);
    },

    async appendObservationIfNew(
      input: AppendQualityObservationInput,
    ): Promise<QualityObservation | null> {
      // INSERT ... ON CONFLICT (completion_id, dimension) WHERE completion_id IS
      // NOT NULL DO NOTHING RETURNING *. A replay (same completion+dimension) hits
      // the partial unique index and returns no row → null (idempotent no-op). The
      // conflict target MUST carry the same partial predicate as the index so it
      // resolves to that index.
      const [row] = await db
        .insert(qualityObservations)
        .values({
          participantId: input.participantId,
          studyId: input.studyId ?? null,
          attemptId: input.attemptId ?? null,
          completionId: input.completionId ?? null,
          dimension: input.dimension,
          signalKind: input.signalKind,
          value: input.value,
          weight: input.weight,
          ...(input.observedAt ? { observedAt: input.observedAt } : {}),
          metadata: input.metadata ?? {},
        })
        .onConflictDoNothing({
          target: [
            qualityObservations.completionId,
            qualityObservations.dimension,
          ],
          where: sql`${qualityObservations.completionId} IS NOT NULL`,
        })
        .returning();
      return row ? toObservation(row) : null;
    },

    async listObservations(
      participantId: string,
      dimension: QualityDimension,
    ): Promise<QualityObservation[]> {
      const rows = await db
        .select()
        .from(qualityObservations)
        .where(
          and(
            eq(qualityObservations.participantId, participantId),
            eq(qualityObservations.dimension, dimension),
          ),
        )
        // `id` tie-breaks same-`observed_at` rows so audit reconstruction is
        // deterministic (codex review #43).
        .orderBy(asc(qualityObservations.observedAt), asc(qualityObservations.id));
      return rows.map(toObservation);
    },

    async getLatestTargetingSpec(
      studyId: string,
    ): Promise<StudyTargetingSpec | null> {
      const [row] = await db
        .select()
        .from(studyTargetingSpecs)
        .where(eq(studyTargetingSpecs.studyId, studyId))
        .orderBy(desc(studyTargetingSpecs.specVersion))
        .limit(1);
      return row ? toSpec(row) : null;
    },

    async upsertTargetingSpec(
      input: UpsertStudyTargetingSpecInput,
    ): Promise<StudyTargetingSpec> {
      const set = {
        quality_weights: input.qualityWeights ?? {},
        minimums: input.minimums ?? {},
        quotas: input.quotas ?? {},
        explorationRate: input.explorationRate ?? 0,
      };
      const [row] = await db
        .insert(studyTargetingSpecs)
        .values({
          studyId: input.studyId,
          specVersion: input.specVersion,
          ...set,
        })
        .onConflictDoUpdate({
          target: [
            studyTargetingSpecs.studyId,
            studyTargetingSpecs.specVersion,
          ],
          set,
        })
        .returning();
      if (!row) throw new Error("upsertTargetingSpec returned no row");
      return toSpec(row);
    },
  };
}
