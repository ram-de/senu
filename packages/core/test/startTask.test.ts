import { describe, expect, it } from "vitest";
import {
  buildLaunchUrl,
  getEarnings,
  getTaskStatus,
  isPaid,
  listAvailableTasks,
  startTask,
  type AttemptStatusView,
  type EarningEntry,
  type EarningsStore,
  type LiveAttempt,
  type StartTaskStudy,
  type TaskCard,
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
}): { store: TaskStore; created: FakeAttempt[] } {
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
      // Same-participant reuse UNDER the lock (codex P1): the pre-check missed but
      // a live attempt exists — return it, write nothing, consume no slot.
      if (opts.reserveReuse) {
        return {
          ok: true,
          id: opts.reserveReuse.id,
          token: opts.reserveReuse.token,
          expiresAt: opts.reserveReuse.expiresAt,
          reused: true,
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
      };
    },
  };
  return { store, created };
}

const STUDY: StartTaskStudy = {
  id: "study_1",
  taskUrl: "https://decisionlab.click/split-the-loot",
  targetCompletions: null,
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

  it("refuses to start a study that doesn't exist (404 reason)", async () => {
    const { store } = fakeTaskStore({ study: null });
    const res = await startTask({ participantId: "p1", studyId: "nope" }, store);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe("study_not_found");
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
