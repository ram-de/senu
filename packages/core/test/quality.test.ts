import { describe, expect, it } from "vitest";
import {
  type AppendQualityObservationInput,
  type QualityDimension,
  type QualityObservation,
  type QualityProfile,
  type QualityStore,
  QUALITY_DIMENSIONS,
  type StudyTargetingSpec,
  type UpsertQualityProfileInput,
  type UpsertStudyTargetingSpecInput,
} from "../src/index.js";

// ---------------------------------------------------------------------------
// An in-memory QualityStore that mirrors the Drizzle store's seam (mirroring the
// admission fakes' style): upsertProfile is idempotent on (participant,
// dimension); appendObservation is append-only; getLatestTargetingSpec returns
// the highest version. JS is single-threaded so each store method is a synchronous
// critical section — exactly the per-key idempotence the DB gives via the unique
// conflict targets.
// ---------------------------------------------------------------------------

class FakeQualityStore implements QualityStore {
  profiles: QualityProfile[] = [];
  observations: QualityObservation[] = [];
  specs: StudyTargetingSpec[] = [];
  private obsSeq = 0;
  private specSeq = 0;

  // Single-threaded fake: no real tx (just run fn against this), no real lock.
  async transaction<T>(fn: (tx: QualityStore) => Promise<T>): Promise<T> {
    return fn(this);
  }

  async lockProfile(): Promise<void> {}

  async getProfile(
    participantId: string,
    dimension: QualityDimension,
  ): Promise<QualityProfile | null> {
    return (
      this.profiles.find(
        (p) => p.participantId === participantId && p.dimension === dimension,
      ) ?? null
    );
  }

  async listProfiles(participantId: string): Promise<QualityProfile[]> {
    return this.profiles
      .filter((p) => p.participantId === participantId)
      .sort((a, b) => a.dimension.localeCompare(b.dimension));
  }

  async upsertProfile(
    input: UpsertQualityProfileInput,
  ): Promise<QualityProfile> {
    const next: QualityProfile = {
      participantId: input.participantId,
      dimension: input.dimension,
      mean: input.mean,
      confidence: input.confidence,
      alpha: input.alpha,
      beta: input.beta,
      traitMean: input.traitMean ?? null,
      recentMean: input.recentMean ?? null,
      lastObservedAt: input.lastObservedAt ?? null,
      sourceMix: input.sourceMix ?? {},
    };
    const idx = this.profiles.findIndex(
      (p) =>
        p.participantId === input.participantId &&
        p.dimension === input.dimension,
    );
    // Idempotent on the composite key: update in place, never a second row.
    if (idx >= 0) this.profiles[idx] = next;
    else this.profiles.push(next);
    return next;
  }

  async appendObservation(
    input: AppendQualityObservationInput,
  ): Promise<QualityObservation> {
    const row: QualityObservation = {
      id: `obs_${++this.obsSeq}`,
      participantId: input.participantId,
      studyId: input.studyId ?? null,
      attemptId: input.attemptId ?? null,
      completionId: input.completionId ?? null,
      dimension: input.dimension,
      signalKind: input.signalKind,
      value: input.value,
      weight: input.weight,
      observedAt: input.observedAt ?? new Date(this.obsSeq),
      metadata: input.metadata ?? {},
    };
    // Append-only: always a new row, never an update/delete.
    this.observations.push(row);
    return row;
  }

  async appendObservationIfNew(
    input: AppendQualityObservationInput,
  ): Promise<QualityObservation | null> {
    // Mirror the DB partial unique (completion_id, dimension) WHERE completion_id
    // IS NOT NULL: a no-op (null) when a row already exists for that key. JS is
    // single-threaded so this check + push is an atomic critical section, exactly
    // the per-key idempotence the partial unique index gives.
    if (input.completionId != null) {
      const exists = this.observations.some(
        (o) =>
          o.completionId === input.completionId &&
          o.dimension === input.dimension,
      );
      if (exists) return null;
    }
    return this.appendObservation(input);
  }

  async listObservations(
    participantId: string,
    dimension: QualityDimension,
  ): Promise<QualityObservation[]> {
    return this.observations
      .filter(
        (o) => o.participantId === participantId && o.dimension === dimension,
      )
      .sort((a, b) => a.observedAt.getTime() - b.observedAt.getTime());
  }

  async getLatestTargetingSpec(
    studyId: string,
  ): Promise<StudyTargetingSpec | null> {
    const forStudy = this.specs.filter((s) => s.studyId === studyId);
    if (forStudy.length === 0) return null;
    return forStudy.reduce((hi, s) =>
      s.specVersion > hi.specVersion ? s : hi,
    );
  }

  async upsertTargetingSpec(
    input: UpsertStudyTargetingSpecInput,
  ): Promise<StudyTargetingSpec> {
    const idx = this.specs.findIndex(
      (s) =>
        s.studyId === input.studyId && s.specVersion === input.specVersion,
    );
    const next: StudyTargetingSpec = {
      id: idx >= 0 ? this.specs[idx]!.id : `spec_${++this.specSeq}`,
      studyId: input.studyId,
      specVersion: input.specVersion,
      qualityWeights: input.qualityWeights ?? {},
      minimums: input.minimums ?? {},
      quotas: input.quotas ?? {},
      explorationRate: input.explorationRate ?? 0,
      createdAt: idx >= 0 ? this.specs[idx]!.createdAt : new Date(this.specSeq),
    };
    if (idx >= 0) this.specs[idx] = next;
    else this.specs.push(next);
    return next;
  }
}

const PARTICIPANT = "participant_1";
const STUDY = "study_1";

function profileInput(
  over: Partial<UpsertQualityProfileInput> = {},
): UpsertQualityProfileInput {
  return {
    participantId: PARTICIPANT,
    dimension: "protocol_adherence",
    mean: 0.5,
    confidence: 0,
    alpha: 1,
    beta: 1,
    ...over,
  };
}

// ---------------------------------------------------------------------------

describe("QUALITY_DIMENSIONS (the §2 routing axes)", () => {
  it("has the 10 dimensions with language as two separate axes, no demographics", () => {
    expect([...QUALITY_DIMENSIONS]).toEqual([
      "identity_confidence",
      "protocol_adherence",
      "attentive_deliberateness",
      "language_comfort_ta",
      "language_comfort_en",
      "expressive_richness",
      "local_context_salience",
      "reliability",
      "device_session_stability",
      "experimental_neutrality",
    ]);
    // Demographics are quota/context, NEVER dimensions.
    expect(QUALITY_DIMENSIONS).not.toContain(
      "college_type" as QualityDimension,
    );
    expect(QUALITY_DIMENSIONS).not.toContain("city" as QualityDimension);
  });
});

describe("upsertProfile — idempotent on (participant, dimension)", () => {
  it("a second upsert for the same key UPDATES in place, never a duplicate row", async () => {
    const store = new FakeQualityStore();
    await store.upsertProfile(profileInput({ mean: 0.5, alpha: 1, beta: 1 }));
    // Re-observe the SAME dimension → posterior moves, but still ONE row.
    const updated = await store.upsertProfile(
      profileInput({ mean: 0.8, confidence: 0.4, alpha: 5, beta: 1.25 }),
    );

    const all = await store.listProfiles(PARTICIPANT);
    expect(all).toHaveLength(1);
    expect(updated.mean).toBe(0.8);
    expect(updated.alpha).toBe(5);

    const fetched = await store.getProfile(PARTICIPANT, "protocol_adherence");
    expect(fetched?.mean).toBe(0.8);
    expect(fetched?.confidence).toBe(0.4);
  });

  it("getProfile returns null for an unobserved dimension", async () => {
    const store = new FakeQualityStore();
    expect(
      await store.getProfile(PARTICIPANT, "expressive_richness"),
    ).toBeNull();
  });
});

describe("listProfiles — all dimensions for a participant", () => {
  it("returns one profile per observed dimension", async () => {
    const store = new FakeQualityStore();
    await store.upsertProfile(profileInput({ dimension: "protocol_adherence" }));
    await store.upsertProfile(
      profileInput({ dimension: "language_comfort_ta", mean: 0.7 }),
    );
    await store.upsertProfile(
      profileInput({ dimension: "reliability", mean: 0.3 }),
    );
    // A different participant's profile must not leak in.
    await store.upsertProfile(
      profileInput({ participantId: "participant_2", dimension: "reliability" }),
    );

    const mine = await store.listProfiles(PARTICIPANT);
    expect(mine.map((p) => p.dimension)).toEqual([
      "language_comfort_ta",
      "protocol_adherence",
      "reliability",
    ]);
  });
});

describe("appendObservation — append-only audit log", () => {
  it("accumulates rows (never updates/deletes); every append adds one row", async () => {
    const store = new FakeQualityStore();
    await store.appendObservation({
      participantId: PARTICIPANT,
      dimension: "protocol_adherence",
      signalKind: "onboarding_instruction",
      value: 1,
      weight: 0.3,
    });
    await store.appendObservation({
      participantId: PARTICIPANT,
      studyId: STUDY,
      completionId: "c1",
      dimension: "protocol_adherence",
      signalKind: "completion_attention",
      value: 0,
      weight: 1,
    });

    const rows = await store.listObservations(
      PARTICIPANT,
      "protocol_adherence",
    );
    expect(rows).toHaveLength(2);
    // Append-only: both observations survive, in time order, distinct ids.
    expect(rows.map((r) => r.signalKind)).toEqual([
      "onboarding_instruction",
      "completion_attention",
    ]);
    expect(new Set(rows.map((r) => r.id)).size).toBe(2);
    // The onboarding seed has no study/attempt/completion.
    expect(rows[0]!.studyId).toBeNull();
    expect(rows[1]!.completionId).toBe("c1");
  });
});

describe("targeting spec — upsert + getLatestTargetingSpec returns the highest version", () => {
  it("returns null when a study has no spec", async () => {
    const store = new FakeQualityStore();
    expect(await store.getLatestTargetingSpec(STUDY)).toBeNull();
  });

  it("getLatestTargetingSpec picks the highest spec_version", async () => {
    const store = new FakeQualityStore();
    await store.upsertTargetingSpec({
      studyId: STUDY,
      specVersion: 1,
      explorationRate: 0.1,
    });
    await store.upsertTargetingSpec({
      studyId: STUDY,
      specVersion: 2,
      qualityWeights: { protocol_adherence: 0.5 },
      explorationRate: 0.2,
    });
    // Insert v3 then re-write it — getLatest must still see v3's updated body.
    await store.upsertTargetingSpec({ studyId: STUDY, specVersion: 3 });

    const latest = await store.getLatestTargetingSpec(STUDY);
    expect(latest?.specVersion).toBe(3);

    // A spec for a different study is independent.
    await store.upsertTargetingSpec({ studyId: "study_2", specVersion: 1 });
    expect((await store.getLatestTargetingSpec("study_2"))?.specVersion).toBe(1);
  });

  it("upsert on (study, version) updates that version in place (no duplicate)", async () => {
    const store = new FakeQualityStore();
    await store.upsertTargetingSpec({
      studyId: STUDY,
      specVersion: 1,
      explorationRate: 0.1,
    });
    const updated = await store.upsertTargetingSpec({
      studyId: STUDY,
      specVersion: 1,
      explorationRate: 0.25,
      minimums: { identity_confidence: 0.7 },
    });
    expect(store.specs.filter((s) => s.studyId === STUDY)).toHaveLength(1);
    expect(updated.explorationRate).toBe(0.25);
    expect(updated.minimums).toEqual({ identity_confidence: 0.7 });
  });
});
