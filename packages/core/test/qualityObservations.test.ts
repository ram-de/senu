import { describe, expect, it } from "vitest";
import {
  RESPONSE_TIME_WARMUP_MIN,
  attentiveDeliberatenessSignal,
  recomputeProfileFromObservations,
  recordCompletionQualitySignals,
  updateProfile,
  type AppendQualityObservationInput,
  type QualityDimension,
  type QualityObservation,
  type QualityProfile,
  type QualityStore,
  type RecordCompletionQualityDeps,
  type ResponseTimeStats,
  type StudyTargetingSpec,
  type UpsertQualityProfileInput,
  type UpsertStudyTargetingSpecInput,
} from "../src/index.js";

// ---------------------------------------------------------------------------
// An in-memory QualityStore that mirrors the Drizzle store's seam, INCLUDING the
// idempotent partial-unique (completion_id, dimension) on appendObservationIfNew.
// ---------------------------------------------------------------------------

class FakeQualityStore implements QualityStore {
  profiles: QualityProfile[] = [];
  observations: QualityObservation[] = [];
  specs: StudyTargetingSpec[] = [];
  private obsSeq = 0;
  upsertCalls = 0;
  transactionCalls = 0;
  lockCalls: Array<{ participantId: string; dimension: QualityDimension }> = [];
  /** When > 0, the NEXT upsert throws (then decrements) — to simulate a partial failure. */
  failUpsertTimes = 0;

  // Single-threaded fake: run fn against `this` (no real tx); idempotency is still
  // exercised via the conflict check in appendObservationIfNew.
  async transaction<T>(fn: (tx: QualityStore) => Promise<T>): Promise<T> {
    this.transactionCalls += 1;
    return fn(this);
  }

  async lockProfile(
    participantId: string,
    dimension: QualityDimension,
  ): Promise<void> {
    this.lockCalls.push({ participantId, dimension });
  }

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
    return this.profiles.filter((p) => p.participantId === participantId);
  }

  async upsertProfile(
    input: UpsertQualityProfileInput,
  ): Promise<QualityProfile> {
    if (this.failUpsertTimes > 0) {
      this.failUpsertTimes -= 1;
      throw new Error("simulated upsert failure (partial-failure test)");
    }
    this.upsertCalls += 1;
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
    this.observations.push(row);
    return row;
  }

  async appendObservationIfNew(
    input: AppendQualityObservationInput,
  ): Promise<QualityObservation | null> {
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

  async getLatestTargetingSpec(): Promise<StudyTargetingSpec | null> {
    return null;
  }

  async upsertTargetingSpec(
    input: UpsertStudyTargetingSpecInput,
  ): Promise<StudyTargetingSpec> {
    const spec: StudyTargetingSpec = {
      id: "spec",
      studyId: input.studyId,
      specVersion: input.specVersion,
      qualityWeights: {},
      minimums: {},
      quotas: {},
      explorationRate: 0,
      createdAt: new Date(),
    };
    this.specs.push(spec);
    return spec;
  }
}

function obs(
  over: Partial<QualityObservation> & {
    dimension: QualityDimension;
    value: number;
    observedAt: Date;
  },
): QualityObservation {
  return {
    id: over.id ?? "o",
    participantId: over.participantId ?? "p1",
    studyId: over.studyId ?? "s1",
    attemptId: over.attemptId ?? null,
    completionId: over.completionId ?? "c1",
    signalKind: over.signalKind ?? "k",
    weight: over.weight ?? 1,
    metadata: over.metadata ?? {},
    ...over,
  };
}

// ===========================================================================
// attentiveDeliberatenessSignal — graded, one-sided fast-penalty (z, threshold 3)
// ===========================================================================

describe("attentiveDeliberatenessSignal — boundaries (#45 fast-only)", () => {
  it("z = −3 ⇒ 0 (implausibly fast, ≥3σ below the mean)", () => {
    expect(attentiveDeliberatenessSignal(-3)).toBe(0);
  });
  it("z = −1.5 ⇒ 0.5 (halfway into the fast tail)", () => {
    expect(attentiveDeliberatenessSignal(-1.5)).toBeCloseTo(0.5, 12);
  });
  it("z = 0 ⇒ 1 (exactly the study mean — full credit)", () => {
    expect(attentiveDeliberatenessSignal(0)).toBe(1);
  });
  it("z = +2 ⇒ 1 (slower-than-typical is NOT penalized)", () => {
    expect(attentiveDeliberatenessSignal(2)).toBe(1);
  });
  it("is clamped: z far below −3 ⇒ 0, z far above 0 ⇒ 1", () => {
    expect(attentiveDeliberatenessSignal(-100)).toBe(0);
    expect(attentiveDeliberatenessSignal(100)).toBe(1);
  });
});

// ===========================================================================
// recomputeProfileFromObservations — pure fold, idempotent + self-healing (§5)
// ===========================================================================

describe("recomputeProfileFromObservations — the source-of-truth fold", () => {
  it("an empty log returns the neutral Beta(1,1) prior", () => {
    const r = recomputeProfileFromObservations([], "reliability");
    expect(r.alpha).toBe(1);
    expect(r.beta).toBe(1);
    expect(r.mean).toBe(0.5);
    expect(r.confidence).toBe(0);
    expect(r.lastObservedAt).toBeNull();
  });

  it("one observation matches a single updateProfile from the neutral prior", () => {
    const t = new Date("2026-06-01T00:00:00Z");
    const dim: QualityDimension = "reliability";
    const single = updateProfile({
      alpha: 1,
      beta: 1,
      lastObservedAt: null,
      now: t,
      halfLifeDays: 45,
      signal: 1,
      weight: 1,
      decays: true,
      nConf: 5,
    });
    const folded = recomputeProfileFromObservations(
      [obs({ dimension: dim, value: 1, observedAt: t })],
      dim,
    );
    expect(folded.alpha).toBeCloseTo(single.alpha, 12);
    expect(folded.beta).toBeCloseTo(single.beta, 12);
    expect(folded.mean).toBeCloseTo(single.mean, 12);
    expect(folded.confidence).toBeCloseTo(single.confidence, 12);
    expect(folded.lastObservedAt).toEqual(t);
  });

  it("REPLAY/duplicate log invariance: appending a duplicate-keyed row never reaches the fold, so the profile is identical (idempotency)", () => {
    // The idempotent append (one row per (completion, dimension)) guarantees the
    // log never contains a duplicate; recompute over the de-duplicated log is the
    // same regardless of how many replays were attempted. Here we assert the fold
    // is a pure function of the log: same log in ⇒ same posterior out.
    const dim: QualityDimension = "reliability";
    const log = [
      obs({ dimension: dim, value: 1, observedAt: new Date(1000), completionId: "c1" }),
      obs({ dimension: dim, value: 1, observedAt: new Date(2000), completionId: "c2" }),
    ];
    const a = recomputeProfileFromObservations(log, dim);
    const b = recomputeProfileFromObservations([...log], dim);
    expect(a).toEqual(b);
  });

  it("folds in observedAt order even when the input is shuffled", () => {
    const dim: QualityDimension = "protocol_adherence";
    const ordered = [
      obs({ dimension: dim, value: 1, observedAt: new Date(1000) }),
      obs({ dimension: dim, value: 0, observedAt: new Date(2000) }),
    ];
    const shuffled = [ordered[1]!, ordered[0]!];
    expect(recomputeProfileFromObservations(shuffled, dim)).toEqual(
      recomputeProfileFromObservations(ordered, dim),
    );
  });
});

// ===========================================================================
// recordCompletionQualitySignals — orchestration (in-memory fakes)
// ===========================================================================

const INPUT = {
  participantId: "p1",
  studyId: "s1",
  attemptId: "a1",
  completionId: "c1",
  durationS: 60,
};

function depsWith(
  store: QualityStore,
  stats: ResponseTimeStats,
  now: Date = new Date("2026-06-22T00:00:00Z"),
): RecordCompletionQualityDeps {
  return {
    quality: store,
    async getStudyResponseTimeStats() {
      return stats;
    },
    now: () => now,
  };
}

describe("recordCompletionQualitySignals — v0 emission", () => {
  it("past warmup: emits 3 observations (attentive + protocol + reliability) and upserts 3 profiles", async () => {
    const store = new FakeQualityStore();
    // count past warmup, stddev > 0; durationS 60 below mean 120 ⇒ z = −1.
    const stats: ResponseTimeStats = {
      count: RESPONSE_TIME_WARMUP_MIN,
      mean: 120,
      stddev: 60,
    };
    const res = await recordCompletionQualitySignals(INPUT, depsWith(store, stats));

    expect(res.emitted.map((e) => e.dimension).sort()).toEqual([
      "attentive_deliberateness",
      "protocol_adherence",
      "reliability",
    ]);
    expect(store.observations).toHaveLength(3);
    expect(store.profiles).toHaveLength(3);
    expect(store.upsertCalls).toBe(3);

    // attentive value = clamp((−1 + 3)/3) = 2/3; metadata carries the z + stats.
    const att = store.observations.find(
      (o) => o.dimension === "attentive_deliberateness",
    )!;
    expect(att.value).toBeCloseTo(2 / 3, 12);
    expect(att.signalKind).toBe("response_time_z");
    expect(att.metadata).toMatchObject({ z: -1, mean: 120, stddev: 60, count: 30 });
    // protocol + reliability are value 1, weight 1.
    for (const d of ["protocol_adherence", "reliability"] as const) {
      const o = store.observations.find((x) => x.dimension === d)!;
      expect(o.value).toBe(1);
      expect(o.weight).toBe(1);
    }
    expect(store.observations.every((o) => o.weight === 1)).toBe(true);
    expect(store.observations.every((o) => o.completionId === "c1")).toBe(true);
  });

  it("pre-warmup: emits ONLY protocol + reliability (no attentive_deliberateness — never a noisy signal)", async () => {
    const store = new FakeQualityStore();
    const stats: ResponseTimeStats = { count: 5, mean: 0, stddev: 0 };
    const res = await recordCompletionQualitySignals(INPUT, depsWith(store, stats));

    expect(res.emitted.map((e) => e.dimension).sort()).toEqual([
      "protocol_adherence",
      "reliability",
    ]);
    expect(
      store.observations.find(
        (o) => o.dimension === "attentive_deliberateness",
      ),
    ).toBeUndefined();
    expect(store.observations).toHaveLength(2);
    expect(store.profiles).toHaveLength(2);
  });

  it("warmup count met but stddev 0 ⇒ still SKIP attentive (degenerate distribution)", async () => {
    const store = new FakeQualityStore();
    const stats: ResponseTimeStats = {
      count: RESPONSE_TIME_WARMUP_MIN,
      mean: 60,
      stddev: 0,
    };
    await recordCompletionQualitySignals(INPUT, depsWith(store, stats));
    expect(
      store.observations.find((o) => o.dimension === "attentive_deliberateness"),
    ).toBeUndefined();
    expect(store.observations).toHaveLength(2);
  });

  it("REPLAY (same completionId): no duplicate observation, appended:false, profile VALUE byte-identical (idempotent refold)", async () => {
    const store = new FakeQualityStore();
    const stats: ResponseTimeStats = {
      count: RESPONSE_TIME_WARMUP_MIN,
      mean: 120,
      stddev: 60,
    };
    await recordCompletionQualitySignals(INPUT, depsWith(store, stats));
    const afterFirst = store.profiles.map((p) => ({ ...p }));
    const obsCountAfterFirst = store.observations.length;

    // Replay the SAME completion — every append is a conflict no-op, but the emit
    // STILL refolds the log and re-upserts (self-healing). The append returns null.
    const replay = await recordCompletionQualitySignals(
      INPUT,
      depsWith(store, stats),
    );

    // No new observations, no new profile rows (the log de-dups via the conflict).
    expect(store.observations).toHaveLength(obsCountAfterFirst);
    expect(store.profiles).toHaveLength(afterFirst.length);
    // Every emitted dimension reports appended:false on the replay.
    expect(replay.emitted.every((e) => e.appended === false)).toBe(true);
    // The refold re-runs (upsertCalls grows — NOT zero) but the VALUE is identical:
    // re-deriving from the same log yields the same posterior, never a double-count.
    expect(store.upsertCalls).toBeGreaterThan(0);
    expect(store.profiles).toEqual(afterFirst);
  });

  it("a SECOND distinct completion appends + refolds (the reliability posterior moves)", async () => {
    const store = new FakeQualityStore();
    const stats: ResponseTimeStats = { count: 5, mean: 0, stddev: 0 }; // pre-warmup
    const now1 = new Date("2026-06-22T00:00:00Z");
    const now2 = new Date("2026-06-23T00:00:00Z");
    await recordCompletionQualitySignals(
      { ...INPUT, completionId: "c1" },
      depsWith(store, stats, now1),
    );
    const rel1 = (await store.getProfile("p1", "reliability"))!.mean;
    await recordCompletionQualitySignals(
      { ...INPUT, completionId: "c2", attemptId: "a2" },
      depsWith(store, stats, now2),
    );
    const rel2 = (await store.getProfile("p1", "reliability"))!.mean;
    // Two positive reliability signals push the mean up from one.
    expect(store.observations.filter((o) => o.dimension === "reliability")).toHaveLength(2);
    expect(rel2).toBeGreaterThan(rel1);
  });

  it("runs each emit inside a transaction and takes a lockProfile per emitted dimension (serialization)", async () => {
    const store = new FakeQualityStore();
    const stats: ResponseTimeStats = {
      count: RESPONSE_TIME_WARMUP_MIN,
      mean: 120,
      stddev: 60,
    };
    const res = await recordCompletionQualitySignals(INPUT, depsWith(store, stats));

    // 3 emitted dimensions ⇒ 3 transactions, 3 lockProfile acquisitions, one per dim.
    expect(res.emitted).toHaveLength(3);
    expect(store.transactionCalls).toBe(3);
    expect(store.lockCalls).toHaveLength(3);
    expect(store.lockCalls.map((l) => l.dimension).sort()).toEqual([
      "attentive_deliberateness",
      "protocol_adherence",
      "reliability",
    ]);
    // Every lock is for THIS participant (the serialization key half).
    expect(store.lockCalls.every((l) => l.participantId === "p1")).toBe(true);
  });

  it("SELF-HEALING: a partial failure (append committed, upsert threw) is repaired by a later refold", async () => {
    const store = new FakeQualityStore();
    const stats: ResponseTimeStats = { count: 5, mean: 0, stddev: 0 }; // pre-warmup
    // Make the VERY FIRST upsert throw. The append for that dimension has already
    // landed in the log (the fake has no real rollback — it MODELS the orphan-drift
    // state a partial failure leaves: observation persisted, profile not updated).
    store.failUpsertTimes = 1;
    await expect(
      recordCompletionQualitySignals(INPUT, depsWith(store, stats)),
    ).rejects.toThrow(/simulated upsert failure/);

    // Drift confirmed: protocol_adherence has an observation but NO profile row.
    const protoObs = store.observations.filter(
      (o) => o.dimension === "protocol_adherence",
    );
    expect(protoObs).toHaveLength(1);
    expect(await store.getProfile("p1", "protocol_adherence")).toBeNull();

    // A REPLAY (same completion) re-appends (conflict no-op) but ALWAYS refolds the
    // log — healing the drift. No new observation row, but the profile now exists
    // and equals a clean fold of the full log.
    store.failUpsertTimes = 0;
    const replay = await recordCompletionQualitySignals(
      INPUT,
      depsWith(store, stats),
    );

    expect(
      store.observations.filter((o) => o.dimension === "protocol_adherence"),
    ).toHaveLength(1); // still one — the append was a conflict no-op
    expect(replay.emitted.find((e) => e.dimension === "protocol_adherence")!.appended).toBe(false);

    const healed = await store.getProfile("p1", "protocol_adherence");
    expect(healed).not.toBeNull();
    const cleanFold = recomputeProfileFromObservations(
      await store.listObservations("p1", "protocol_adherence"),
      "protocol_adherence",
    );
    expect(healed!.mean).toBeCloseTo(cleanFold.mean, 12);
    expect(healed!.alpha).toBeCloseTo(cleanFold.alpha, 12);
    expect(healed!.beta).toBeCloseTo(cleanFold.beta, 12);
    expect(healed!.confidence).toBeCloseTo(cleanFold.confidence, 12);
  });
});
