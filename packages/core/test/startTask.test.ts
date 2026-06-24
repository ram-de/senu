import { describe, expect, it } from "vitest";
import {
  buildLaunchUrl,
  getEarnings,
  getTaskStatus,
  isEligibleForStudy,
  isPaid,
  listAvailableTasks,
  meetsTargetingMinimums,
  parseTargetingMinimums,
  startTask,
  TARGETING_MIN_OBSERVATIONS,
  type AttemptStatusView,
  type EarningEntry,
  type EarningsStore,
  type LiveAttempt,
  type QualityDimension,
  type QualityProfile,
  type StartTaskStudy,
  type StudyTargetingSpec,
  type TaskCard,
  type TaskListQualityStore,
  type TaskListStore,
  type TaskStatusStore,
  type TaskStore,
} from "../src/index.js";

// --- in-memory TaskStore fake --------------------------------------------

interface FakeAttempt {
  id: string;
  participantId: string;
  studyId: string;
  token: string;
  arm: string | null;
  expiresAt: Date;
}

function fakeTaskStore(opts: {
  study?: StartTaskStudy | null;
  completed?: Set<string>; // `${participantId}:${studyId}`
  live?: LiveAttempt | null;
  /** Pre-existing fill (completed + live-issued) the reservation counts against. */
  existingFill?: number;
  /**
   * Simulate the same-participant reuse the real store does UNDER the lock: the
   * `getLiveAttempt` pre-check missed (concurrent race), but `reserveAttempt`
   * finds an existing live attempt and returns it instead of a new slot.
   */
  reserveReuse?: LiveAttempt | null;
  /**
   * Simulate the study being DELETED in the window between `getStudyForStart`'s
   * pre-read and the reservation's `FOR UPDATE` lock: `reserveAttempt`'s locked
   * read finds no row and returns a typed `study_not_found` miss.
   */
  reserveMiss?: boolean;
  /**
   * The task URL the reservation lock reads — simulates a frozen-field edit that
   * committed AFTER `getStudyForStart`'s pre-lock read but BEFORE the lock, so
   * the launch URL must reflect THIS, not `study.taskUrl`. Defaults to the
   * study's URL (no edit raced the start).
   */
  lockedTaskUrl?: string;
}): { store: TaskStore; created: FakeAttempt[] } {
  const DEFAULT_TASK_URL = "https://decisionlab.click/split-the-loot";
  const lockedTaskUrl = () =>
    opts.lockedTaskUrl ?? opts.study?.taskUrl ?? DEFAULT_TASK_URL;
  const created: FakeAttempt[] = [];
  let seq = 0;
  const store: TaskStore = {
    async getStudyForStart(id) {
      const s =
        opts.study === undefined
          ? {
              id,
              taskUrl: "https://decisionlab.click/split-the-loot",
              targetCompletions: null,
              lockedAt: null,
            }
          : opts.study;
      return s && s.id === id ? s : null;
    },
    async hasCompletedStudy(p, s) {
      return opts.completed?.has(`${p}:${s}`) ?? false;
    },
    async getLiveAttempt() {
      return opts.live ?? null;
    },
    async reserveAttempt(input) {
      // Study deleted between the pre-read and the lock → typed miss, not a throw.
      if (opts.reserveMiss) {
        return { ok: false, reason: "study_not_found" };
      }
      // Same-participant reuse UNDER the lock (codex P1): the pre-check missed but
      // a live attempt exists — return it, write nothing, consume no slot.
      if (opts.reserveReuse) {
        return {
          ok: true,
          id: opts.reserveReuse.id,
          token: opts.reserveReuse.token,
          expiresAt: opts.reserveReuse.expiresAt,
          reused: true,
          taskUrl: lockedTaskUrl(),
        };
      }
      // Mirror the real atomic reservation: a capped study is full when
      // existingFill + already-created >= target (expired tokens already excluded
      // by the caller of existingFill). Uncapped inserts unconditionally.
      if (input.targetCompletions !== null) {
        const fill = (opts.existingFill ?? 0) + created.length;
        if (fill >= input.targetCompletions) {
          return { ok: false, reason: "study_full" };
        }
      }
      const { targetCompletions: _t, now: _n, ...attempt } = input;
      const a: FakeAttempt = { id: `attempt_${++seq}`, ...attempt };
      created.push(a);
      return {
        ok: true,
        id: a.id,
        token: input.token,
        expiresAt: input.expiresAt,
        reused: false,
        taskUrl: lockedTaskUrl(),
      };
    },
  };
  return { store, created };
}

const STUDY: StartTaskStudy = {
  id: "study_1",
  taskUrl: "https://decisionlab.click/split-the-loot",
  targetCompletions: null,
  lockedAt: null,
};

describe("startTask — token issuance", () => {
  it("issues a fresh token for a new attempt, with a null arm (Mode A) and an expiry", async () => {
    const now = new Date("2026-06-21T09:00:00Z");
    const { store, created } = fakeTaskStore({ study: STUDY });

    const res = await startTask(
      { participantId: "p1", studyId: "study_1", now: () => now, ttlMs: 7200_000 },
      store,
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.reused).toBe(false);
    expect(res.token).toMatch(/^senu_/);
    // Mode-A experiment: the attempt is issued with arm = null (§7.3).
    expect(created).toHaveLength(1);
    expect(created[0]!.arm).toBeNull();
    // Expiry is now + ttl.
    expect(res.expiresAt.getTime()).toBe(now.getTime() + 7200_000);
    // Launch URL carries the token + a senulabs.ai/complete redirect.
    expect(res.launchUrl).toContain("participant_id=" + res.token);
    expect(res.launchUrl).toContain("senulabs.ai%2Fcomplete");
  });

  it("builds the launch URL from the task URL read UNDER the reservation lock", async () => {
    const now = new Date("2026-06-21T09:00:00Z");
    // A frozen-field edit changed the task URL AFTER getStudyForStart's pre-lock
    // read but BEFORE the reservation lock; reserveAttempt reads the NEW url
    // under the lock, so the launch URL must use it — never the stale pre-lock
    // `study.taskUrl`.
    const { store } = fakeTaskStore({
      study: STUDY, // pre-lock read → old url (split-the-loot)
      lockedTaskUrl: "https://decisionlab.click/edited-after-prelock",
    });

    const res = await startTask(
      { participantId: "p1", studyId: "study_1", now: () => now, ttlMs: 7200_000 },
      store,
    );

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.taskUrl).toBe("https://decisionlab.click/edited-after-prelock");
    expect(res.launchUrl).toContain("decisionlab.click/edited-after-prelock");
    expect(res.launchUrl).not.toContain("split-the-loot");
  });

  it("refuses to start a study that doesn't exist (404 reason)", async () => {
    const { store } = fakeTaskStore({ study: null });
    const res = await startTask({ participantId: "p1", studyId: "nope" }, store);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe("study_not_found");
  });

  it("maps a reservation-time study miss to study_not_found, not a throw (#73)", async () => {
    // The study passes the pre-read (getStudyForStart) but is DELETED before the
    // reservation lock — reserveAttempt returns the typed miss. startTask must
    // surface `study_not_found` (the graceful 404), never let the throw escape.
    const { store, created } = fakeTaskStore({ study: STUDY, reserveMiss: true });
    const res = await startTask(
      { participantId: "p1", studyId: "study_1" },
      store,
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe("study_not_found");
    // Nothing minted — the reservation failed cleanly.
    expect(created).toHaveLength(0);
  });

  it("refuses to start an already-completed study (no double-earn)", async () => {
    const { store, created } = fakeTaskStore({
      study: STUDY,
      completed: new Set(["p1:study_1"]),
    });
    const res = await startTask({ participantId: "p1", studyId: "study_1" }, store);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe("already_completed");
    expect(created).toHaveLength(0);
  });

  it("#121: allowRepeatParticipants=true lets an already-completed participant start AGAIN", async () => {
    const REPEAT: StartTaskStudy = {
      id: "study_1",
      taskUrl: "https://decisionlab.click/split-the-loot",
      targetCompletions: null,
      lockedAt: null,
      allowRepeatParticipants: true,
    };
    const { store, created } = fakeTaskStore({
      study: REPEAT,
      // The participant ALREADY completed this study — would be blocked on a normal
      // study, but the repeat flag skips the gate so a fresh attempt is minted.
      completed: new Set(["p1:study_1"]),
    });
    const res = await startTask({ participantId: "p1", studyId: "study_1" }, store);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.reused).toBe(false);
    // A fresh attempt WAS minted for the repeat play.
    expect(created).toHaveLength(1);
  });

  it("#121: default-off (flag absent) STILL blocks an already-completed participant", async () => {
    // STUDY carries no allowRepeatParticipants (undefined ⇒ false) — the strict
    // no-op: byte-identical to the prior already_completed behaviour.
    const { store, created } = fakeTaskStore({
      study: STUDY,
      completed: new Set(["p1:study_1"]),
    });
    const res = await startTask({ participantId: "p1", studyId: "study_1" }, store);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe("already_completed");
    expect(created).toHaveLength(0);
  });

  it("#121: a repeat study STILL refuses past the budget cap (target per completion)", async () => {
    const REPEAT_CAPPED: StartTaskStudy = {
      id: "study_1",
      taskUrl: "https://decisionlab.click/split-the-loot",
      targetCompletions: 2,
      lockedAt: null,
      allowRepeatParticipants: true,
    };
    // The study is already full (2 completions reserved) — the repeat flag relaxes
    // the per-participant gate but NEVER the budget. A repeat start is refused full.
    const { store, created } = fakeTaskStore({
      study: REPEAT_CAPPED,
      completed: new Set(["p1:study_1"]),
      existingFill: 2,
    });
    const res = await startTask({ participantId: "p1", studyId: "study_1" }, store);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe("study_full");
    expect(created).toHaveLength(0);
  });

  it("refuses to start an operator-LOCKED study (study_locked), writing nothing", async () => {
    const LOCKED: StartTaskStudy = {
      id: "study_1",
      taskUrl: "https://decisionlab.click/split-the-loot",
      targetCompletions: null,
      lockedAt: new Date("2026-06-21T08:00:00Z"),
    };
    const { store, created } = fakeTaskStore({ study: LOCKED });
    const res = await startTask(
      { participantId: "p1", studyId: "study_1" },
      store,
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe("study_locked");
    // The write gate refuses BEFORE reserving — no attempt minted.
    expect(created).toHaveLength(0);
  });

  it("reuses a live unexpired attempt instead of minting a second token", async () => {
    const live: LiveAttempt = {
      id: "attempt_live",
      token: "senu_existing_token",
      expiresAt: new Date("2026-06-21T11:00:00Z"),
    };
    const { store, created } = fakeTaskStore({ study: STUDY, live });
    const res = await startTask({ participantId: "p1", studyId: "study_1" }, store);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.reused).toBe(true);
    expect(res.token).toBe("senu_existing_token");
    expect(res.attemptId).toBe("attempt_live");
    // No new attempt minted.
    expect(created).toHaveLength(0);
  });
});

describe("startTask — budget cap reservation (build: study budget cap)", () => {
  const CAPPED: StartTaskStudy = {
    id: "study_1",
    taskUrl: "https://decisionlab.click/split-the-loot",
    targetCompletions: 2,
    lockedAt: null,
  };

  it("issues normally while the study is under its target (reservation taken)", async () => {
    const { store, created } = fakeTaskStore({
      study: CAPPED,
      existingFill: 1, // 1 of 2 taken; one slot left
    });
    const res = await startTask(
      { participantId: "p1", studyId: "study_1" },
      store,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.reused).toBe(false);
    expect(created).toHaveLength(1);
  });

  it("refuses (study_full) once filled = target, counting completed + live-issued", async () => {
    const { store, created } = fakeTaskStore({
      study: CAPPED,
      existingFill: 2, // already at target
    });
    const res = await startTask(
      { participantId: "p2", studyId: "study_1" },
      store,
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe("study_full");
    // No reservation written for a full study — the student does no work.
    expect(created).toHaveLength(0);
  });

  it("honors a reused reservation: a concurrent same-participant start resumes the existing token, not the minted one (codex P1)", async () => {
    // getLiveAttempt pre-check misses (race), but reserveAttempt finds the
    // participant's existing live attempt under the lock and returns it. startTask
    // MUST surface that persisted token + expiry — the freshly-minted token was
    // never written, so a launch URL carrying it would 404 at the webhook.
    const existing: LiveAttempt = {
      id: "attempt_existing",
      token: "senu_already_persisted",
      expiresAt: new Date("2026-06-21T11:00:00Z"),
    };
    const { store, created } = fakeTaskStore({
      study: CAPPED,
      existingFill: 0,
      reserveReuse: existing,
    });
    const res = await startTask(
      { participantId: "p1", studyId: "study_1" },
      store,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.reused).toBe(true);
    expect(res.token).toBe("senu_already_persisted");
    expect(res.attemptId).toBe("attempt_existing");
    expect(res.expiresAt).toEqual(existing.expiresAt);
    // Launch URL carries the PERSISTED token, never the minted-but-unwritten one.
    expect(res.launchUrl).toContain("participant_id=senu_already_persisted");
    // No new slot burned — the whole point of reuse-under-lock.
    expect(created).toHaveLength(0);
  });

  it("the reservation is the guarantee: at N-1, only ONE of two starts issues", async () => {
    // One slot left (target 2, fill 1). Two starts race the SAME store: the fake
    // reserveAttempt counts already-created attempts, so the second sees the slot
    // gone — exactly the atomic count-and-insert the DB does FOR UPDATE.
    const { store, created } = fakeTaskStore({
      study: CAPPED,
      existingFill: 1,
    });
    const a = await startTask(
      { participantId: "p1", studyId: "study_1" },
      store,
    );
    const b = await startTask(
      { participantId: "p2", studyId: "study_1" },
      store,
    );
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.reason).toBe("study_full");
    // Exactly one slot consumed — never oversold.
    expect(created).toHaveLength(1);
  });

  it("an uncapped (null) study is never full — issues regardless of fill", async () => {
    const { store, created } = fakeTaskStore({
      study: STUDY, // targetCompletions: null
      existingFill: 9999,
    });
    const res = await startTask(
      { participantId: "p1", studyId: "study_1" },
      store,
    );
    expect(res.ok).toBe(true);
    expect(created).toHaveLength(1);
  });
});

describe("buildLaunchUrl", () => {
  it("appends participant_id + a complete redirect", () => {
    const url = buildLaunchUrl(
      "https://decisionlab.click/x",
      "TOK",
      "https://senulabs.ai/complete",
    );
    const u = new URL(url);
    expect(u.searchParams.get("participant_id")).toBe("TOK");
    const redirect = new URL(u.searchParams.get("redirect")!);
    expect(redirect.searchParams.get("token")).toBe("TOK");
  });
});

// --- status -----------------------------------------------------------------

// Store that only resolves the ("known", "owner") pair — i.e. a token scoped to
// its owning participant. Any other (token, participant) returns null.
function fakeStatusStore(view: AttemptStatusView | null): TaskStatusStore {
  return {
    async getAttemptStatus(token, participantId) {
      return token === "known" && participantId === "owner" ? view : null;
    },
  };
}

describe("getTaskStatus", () => {
  const view: AttemptStatusView = {
    attemptStatus: "completed",
    completed: true,
    amountPaise: 5000n,
    payoutState: "created",
  };

  it("returns the attempt status + payout state for the owning participant", async () => {
    const res = await getTaskStatus("known", "owner", fakeStatusStore(view));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.status.completed).toBe(true);
    expect(res.status.payoutState).toBe("created");
  });

  it("returns unknown_token for an unrecognized token", async () => {
    const res = await getTaskStatus("nope", "owner", fakeStatusStore(null));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe("unknown_token");
  });

  it("does NOT leak another participant's status by token (IDOR, codex P1)", async () => {
    // Participant "attacker" knows the real token "known" but it isn't theirs.
    const res = await getTaskStatus("known", "attacker", fakeStatusStore(view));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe("unknown_token");
  });
});

// --- task list ---------------------------------------------------------------

describe("listAvailableTasks", () => {
  it("returns the store's available cards (completed excluded by the store)", async () => {
    const cards: TaskCard[] = [
      {
        studyId: "study_1",
        title: "Split the Loot",
        pricePaise: 5000n,
        bonusPaise: 2000n,
        minTimeS: 60,
        full: false,
      },
    ];
    const store: TaskListStore = {
      async listAvailableStudies() {
        return cards;
      },
    };
    const res = await listAvailableTasks("p1", store);
    expect(res).toEqual(cards);
  });
});

// --- §8 v0 targeting-spec quality filter (#47) -------------------------------

/** Build a QualityProfile from (dimension, mean, nEff) — alpha/beta carry the
 *  nEff (= alpha+beta−2) and the requested Beta mean, so listAvailableTasks's
 *  effectiveSampleSize(alpha,beta) recovers exactly `nEff`. */
function profile(
  participantId: string,
  dimension: QualityDimension,
  mean: number,
  nEff: number,
): QualityProfile {
  // total = nEff + 2; alpha = mean·total; beta = total − alpha ⇒ mean exact.
  const total = nEff + 2;
  const alpha = mean * total;
  return {
    participantId,
    dimension,
    mean,
    confidence: 0,
    alpha,
    beta: total - alpha,
    traitMean: null,
    recentMean: null,
    lastObservedAt: null,
    sourceMix: {},
  };
}

function spec(studyId: string, minimums: Record<string, unknown>): StudyTargetingSpec {
  return {
    id: `spec_${studyId}`,
    studyId,
    specVersion: 1,
    qualityWeights: {},
    minimums,
    quotas: {},
    explorationRate: 0,
    createdAt: new Date(),
  };
}

describe("parseTargetingMinimums (#47)", () => {
  it("keeps real dimensions with finite numeric thresholds", () => {
    const out = parseTargetingMinimums({
      protocol_adherence: 0.45,
      language_comfort_ta: 0.7,
    });
    expect(out.get("protocol_adherence")).toBe(0.45);
    expect(out.get("language_comfort_ta")).toBe(0.7);
    expect(out.size).toBe(2);
  });

  it("drops unknown dimension keys and non-numeric / non-finite values", () => {
    const out = parseTargetingMinimums({
      not_a_dimension: 0.9, // unknown key
      college_prestige: 0.5, // unknown key
      protocol_adherence: "0.45", // string, not a number
      identity_confidence: Number.NaN, // not finite
      reliability: Number.POSITIVE_INFINITY, // not finite
      local_context_salience: { nested: 1 }, // object
      attentive_deliberateness: 0.6, // the one valid entry
    });
    expect(out.size).toBe(1);
    expect(out.get("attentive_deliberateness")).toBe(0.6);
  });
});

describe("meetsTargetingMinimums (#47, §8 v0)", () => {
  it("empty minimums ⇒ eligible (no gate)", () => {
    const profiles = new Map<QualityDimension, { mean: number; nEff: number }>();
    expect(meetsTargetingMinimums(profiles, new Map())).toBe(true);
  });

  it("confidently-above (nEff ≥ 3, mean ≥ θ) ⇒ eligible", () => {
    const profiles = new Map([
      ["protocol_adherence" as QualityDimension, { mean: 0.6, nEff: 5 }],
    ]);
    const minimums = new Map([["protocol_adherence" as QualityDimension, 0.45]]);
    expect(meetsTargetingMinimums(profiles, minimums)).toBe(true);
  });

  it("confidently-below (nEff ≥ 3, mean < θ) ⇒ excluded", () => {
    const profiles = new Map([
      ["protocol_adherence" as QualityDimension, { mean: 0.3, nEff: 5 }],
    ]);
    const minimums = new Map([["protocol_adherence" as QualityDimension, 0.45]]);
    expect(meetsTargetingMinimums(profiles, minimums)).toBe(false);
  });

  it("fresh / low-evidence (nEff < 3) ⇒ excluded even if the thin mean clears θ (the deliberate §8 tradeoff)", () => {
    const profiles = new Map([
      ["protocol_adherence" as QualityDimension, { mean: 0.99, nEff: 2 }],
    ]);
    const minimums = new Map([["protocol_adherence" as QualityDimension, 0.45]]);
    expect(meetsTargetingMinimums(profiles, minimums)).toBe(false);
    // nEff exactly at the floor (3) passes.
    expect(TARGETING_MIN_OBSERVATIONS).toBe(3);
    const atFloor = new Map([
      ["protocol_adherence" as QualityDimension, { mean: 0.5, nEff: 3 }],
    ]);
    expect(meetsTargetingMinimums(atFloor, minimums)).toBe(true);
  });

  it("a missing profile for a required dimension ⇒ excluded", () => {
    const profiles = new Map([
      ["reliability" as QualityDimension, { mean: 0.9, nEff: 10 }],
    ]);
    const minimums = new Map([["protocol_adherence" as QualityDimension, 0.45]]);
    expect(meetsTargetingMinimums(profiles, minimums)).toBe(false);
  });

  it("non-finite nEff/mean (a bad write) ⇒ excluded, never passing on NaN", () => {
    const minimums = new Map([["protocol_adherence" as QualityDimension, 0.45]]);
    const nanNEff = new Map([
      ["protocol_adherence" as QualityDimension, { mean: 0.9, nEff: Number.NaN }],
    ]);
    expect(meetsTargetingMinimums(nanNEff, minimums)).toBe(false);
    const nanMean = new Map([
      ["protocol_adherence" as QualityDimension, { mean: Number.NaN, nEff: 5 }],
    ]);
    expect(meetsTargetingMinimums(nanMean, minimums)).toBe(false);
  });

  it("multi-dim: must satisfy ALL required dimensions", () => {
    const profiles = new Map([
      ["protocol_adherence" as QualityDimension, { mean: 0.6, nEff: 5 }],
      ["language_comfort_ta" as QualityDimension, { mean: 0.4, nEff: 5 }],
    ]);
    const minimums = new Map([
      ["protocol_adherence" as QualityDimension, 0.45],
      ["language_comfort_ta" as QualityDimension, 0.7], // this one fails
    ]);
    expect(meetsTargetingMinimums(profiles, minimums)).toBe(false);
    // Loosen the failing one → all satisfied.
    expect(
      meetsTargetingMinimums(
        profiles,
        new Map([
          ["protocol_adherence" as QualityDimension, 0.45],
          ["language_comfort_ta" as QualityDimension, 0.4],
        ]),
      ),
    ).toBe(true);
  });
});

describe("listAvailableTasks — §8 v0 quality filter integration (#47)", () => {
  const CARDS: TaskCard[] = [
    {
      studyId: "spec_study",
      title: "Tamil cultural eval",
      pricePaise: 5000n,
      bonusPaise: 0n,
      minTimeS: 60,
      full: false,
    },
    {
      studyId: "open_study",
      title: "Open survey",
      pricePaise: 4000n,
      bonusPaise: 0n,
      minTimeS: 60,
      full: false,
    },
  ];

  function listStore(): TaskListStore {
    return {
      async listAvailableStudies() {
        return CARDS;
      },
    };
  }

  /** Fake quality store: a participant profile vector + a per-study spec map. */
  function qualityStore(opts: {
    profiles?: QualityProfile[];
    specs?: Record<string, StudyTargetingSpec | null>;
    throwOn?: "listProfiles" | "getLatestTargetingSpec";
  }): TaskListQualityStore {
    return {
      async listProfiles() {
        if (opts.throwOn === "listProfiles") throw new Error("boom");
        return opts.profiles ?? [];
      },
      async getLatestTargetingSpec(studyId) {
        if (opts.throwOn === "getLatestTargetingSpec") throw new Error("boom");
        return opts.specs?.[studyId] ?? null;
      },
    };
  }

  it("no quality arg ⇒ all cards (back-compat, unchanged)", async () => {
    const res = await listAvailableTasks("p1", listStore());
    expect(res).toEqual(CARDS);
  });

  it("filters out a spec'd study the participant FAILS; keeps un-spec'd cards", async () => {
    const res = await listAvailableTasks(
      "p1",
      listStore(),
      qualityStore({
        // Below the threshold on the required dim.
        profiles: [profile("p1", "protocol_adherence", 0.3, 5)],
        specs: {
          spec_study: spec("spec_study", { protocol_adherence: 0.45 }),
          open_study: null, // no spec → always passes
        },
      }),
    );
    expect(res.map((c) => c.studyId)).toEqual(["open_study"]);
  });

  it("keeps a spec'd card the participant PASSES", async () => {
    const res = await listAvailableTasks(
      "p1",
      listStore(),
      qualityStore({
        profiles: [profile("p1", "protocol_adherence", 0.6, 5)],
        specs: {
          spec_study: spec("spec_study", { protocol_adherence: 0.45 }),
          open_study: null,
        },
      }),
    );
    expect(res.map((c) => c.studyId)).toEqual(["spec_study", "open_study"]);
  });

  it("a spec with no parsable minimums gates no one (card retained)", async () => {
    const res = await listAvailableTasks(
      "p1",
      listStore(),
      qualityStore({
        profiles: [],
        specs: {
          // All keys invalid → parsed minimums empty → no gate.
          spec_study: spec("spec_study", { not_a_dim: 0.9 }),
          open_study: null,
        },
      }),
    );
    expect(res.map((c) => c.studyId)).toEqual(["spec_study", "open_study"]);
  });

  it("FAIL-OPEN: listProfiles throwing ⇒ all cards returned (never a blank home)", async () => {
    const res = await listAvailableTasks(
      "p1",
      listStore(),
      qualityStore({ throwOn: "listProfiles" }),
    );
    expect(res).toEqual(CARDS);
  });

  it("FAIL-OPEN: getLatestTargetingSpec throwing ⇒ all cards returned", async () => {
    const res = await listAvailableTasks(
      "p1",
      listStore(),
      qualityStore({
        profiles: [profile("p1", "protocol_adherence", 0.6, 5)],
        throwOn: "getLatestTargetingSpec",
      }),
    );
    expect(res).toEqual(CARDS);
  });
});

describe("isEligibleForStudy — fail-CLOSED quality-as-eligibility write gate (#115)", () => {
  function qStore(opts: {
    profiles?: QualityProfile[];
    specs?: Record<string, StudyTargetingSpec | null>;
    throwOn?: "listProfiles" | "getLatestTargetingSpec";
  }): TaskListQualityStore {
    return {
      async listProfiles() {
        if (opts.throwOn === "listProfiles") throw new Error("boom");
        return opts.profiles ?? [];
      },
      async getLatestTargetingSpec(studyId) {
        if (opts.throwOn === "getLatestTargetingSpec") throw new Error("boom");
        return opts.specs?.[studyId] ?? null;
      },
    };
  }

  it("no targeting spec ⇒ eligible (open to all)", async () => {
    const ok = await isEligibleForStudy("p1", "s1", qStore({ specs: { s1: null } }));
    expect(ok).toBe(true);
  });

  it("empty/unparsable minimums ⇒ eligible (no gate)", async () => {
    const ok = await isEligibleForStudy(
      "p1",
      "s1",
      qStore({ specs: { s1: spec("s1", { not_a_dim: 0.9 }) } }),
    );
    expect(ok).toBe(true);
  });

  it("participant ABOVE θ with enough evidence ⇒ eligible", async () => {
    const ok = await isEligibleForStudy(
      "p1",
      "s1",
      qStore({
        profiles: [profile("p1", "protocol_adherence", 0.8, 5)],
        specs: { s1: spec("s1", { protocol_adherence: 0.6 }) },
      }),
    );
    expect(ok).toBe(true);
  });

  it("participant BELOW θ ⇒ NOT eligible (eligibility actually gates)", async () => {
    const ok = await isEligibleForStudy(
      "p1",
      "s1",
      qStore({
        profiles: [profile("p1", "protocol_adherence", 0.4, 5)],
        specs: { s1: spec("s1", { protocol_adherence: 0.6 }) },
      }),
    );
    expect(ok).toBe(false);
  });

  it("FAIL-CLOSED: a quality-store error refuses the start (opposite of the list filter)", async () => {
    const ok = await isEligibleForStudy(
      "p1",
      "s1",
      qStore({
        specs: { s1: spec("s1", { protocol_adherence: 0.6 }) },
        throwOn: "listProfiles",
      }),
    );
    expect(ok).toBe(false);
  });
});

describe("startTask — quality-as-eligibility write gate (#115)", () => {
  function qStore(specs: Record<string, StudyTargetingSpec | null>, profiles: QualityProfile[]): TaskListQualityStore {
    return {
      async listProfiles() {
        return profiles;
      },
      async getLatestTargetingSpec(studyId) {
        return specs[studyId] ?? null;
      },
    };
  }

  it("REFUSES (not_eligible) a gated study the participant doesn't meet — no attempt minted", async () => {
    const { store, created } = fakeTaskStore({ study: STUDY });
    const res = await startTask(
      { participantId: "p1", studyId: "study_1" },
      store,
      qStore(
        { study_1: spec("study_1", { protocol_adherence: 0.6 }) },
        [profile("p1", "protocol_adherence", 0.3, 5)],
      ),
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe("not_eligible");
    // The gate is fail-CLOSED at the WRITE: nothing was reserved.
    expect(created).toHaveLength(0);
  });

  it("ALLOWS an eligible participant on a gated study (attempt minted)", async () => {
    const { store, created } = fakeTaskStore({ study: STUDY });
    const res = await startTask(
      { participantId: "p1", studyId: "study_1" },
      store,
      qStore(
        { study_1: spec("study_1", { protocol_adherence: 0.6 }) },
        [profile("p1", "protocol_adherence", 0.8, 5)],
      ),
    );
    expect(res.ok).toBe(true);
    expect(created).toHaveLength(1);
  });

  it("an un-gated study is unaffected by the quality store (open to all)", async () => {
    const { store, created } = fakeTaskStore({ study: STUDY });
    const res = await startTask(
      { participantId: "p1", studyId: "study_1" },
      store,
      qStore({ study_1: null }, []),
    );
    expect(res.ok).toBe(true);
    expect(created).toHaveLength(1);
  });

  it("without a quality store, start is unchanged (back-compat)", async () => {
    const { store, created } = fakeTaskStore({ study: STUDY });
    const res = await startTask({ participantId: "p1", studyId: "study_1" }, store);
    expect(res.ok).toBe(true);
    expect(created).toHaveLength(1);
  });
});

// --- earnings + payout-green rule --------------------------------------------

function fakeEarningsStore(entries: EarningEntry[]): EarningsStore {
  return {
    async listEarnings() {
      return entries;
    },
  };
}

describe("getEarnings — totals + the payout-green rule (§9)", () => {
  const entries: EarningEntry[] = [
    {
      completionId: "c1",
      studyTitle: "Mock Checkout",
      amountPaise: 5000n,
      verifiedAt: new Date(),
      payoutState: "paid",
      utr: "UTR1",
      bonus: null,
    },
    {
      completionId: "c2",
      studyTitle: "Trust Game",
      amountPaise: 4000n,
      verifiedAt: new Date(),
      payoutState: "created", // in-flight — NOT confirmed money
      utr: null,
      bonus: null,
    },
  ];

  it("totalEarned counts paid + in-flight; totalConfirmed counts ONLY paid", async () => {
    const view = await getEarnings("p1", fakeEarningsStore(entries));
    expect(view.totalEarnedPaise).toBe(9000n); // 5000 + 4000
    // Only the `paid` 5000 is confirmed money (payout-green eligible, §9).
    expect(view.totalConfirmedPaise).toBe(5000n);
  });

  it("isPaid is true ONLY for the paid state — created/processing are not green", () => {
    expect(isPaid("paid")).toBe(true);
    expect(isPaid("created")).toBe(false);
    expect(isPaid("processing")).toBe(false);
    expect(isPaid("failed")).toBe(false);
    expect(isPaid(null)).toBe(false);
  });
});

// Build #7 — the effort-bonus in the passbook, honestly (§9).
describe("getEarnings — base + bonus states (build #7, §9)", () => {
  it("a HELD bonus is excluded from earned (not yet owed) and never confirmed", async () => {
    const view = await getEarnings(
      "p1",
      fakeEarningsStore([
        {
          completionId: "c1",
          studyTitle: "Split the Loot",
          amountPaise: 5000n, // base, paid
          verifiedAt: new Date(),
          payoutState: "paid",
          utr: "UTR1",
          bonus: { amountPaise: 2000n, payoutState: "held", utr: null },
        },
      ]),
    );
    // Earned = base only (held bonus is potential, not owed). Confirmed = base.
    expect(view.totalEarnedPaise).toBe(5000n);
    expect(view.totalConfirmedPaise).toBe(5000n);
  });

  it("a released-but-unpaid bonus counts toward earned (ink) but NOT confirmed (not green yet)", async () => {
    const view = await getEarnings(
      "p1",
      fakeEarningsStore([
        {
          completionId: "c1",
          studyTitle: "Split the Loot",
          amountPaise: 5000n,
          verifiedAt: new Date(),
          payoutState: "paid",
          utr: "UTR1",
          bonus: { amountPaise: 2000n, payoutState: "processing", utr: null },
        },
      ]),
    );
    expect(view.totalEarnedPaise).toBe(7000n); // base + released bonus (owed)
    expect(view.totalConfirmedPaise).toBe(5000n); // bonus not paid → not green
  });

  it("a PAID bonus is the only bonus state that turns green (confirmed)", async () => {
    const view = await getEarnings(
      "p1",
      fakeEarningsStore([
        {
          completionId: "c1",
          studyTitle: "Split the Loot",
          amountPaise: 5000n,
          verifiedAt: new Date(),
          payoutState: "paid",
          utr: "UTR1",
          bonus: { amountPaise: 2000n, payoutState: "paid", utr: "UTR2" },
        },
      ]),
    );
    expect(view.totalEarnedPaise).toBe(7000n);
    expect(view.totalConfirmedPaise).toBe(7000n); // base + bonus both green
  });
});
