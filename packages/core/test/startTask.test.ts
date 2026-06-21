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
}): { store: TaskStore; created: FakeAttempt[] } {
  const created: FakeAttempt[] = [];
  let seq = 0;
  const store: TaskStore = {
    async getStudyForStart(id) {
      const s = opts.study === undefined
        ? { id, taskUrl: "https://decisionlab.click/split-the-loot" }
        : opts.study;
      return s && s.id === id ? s : null;
    },
    async hasCompletedStudy(p, s) {
      return opts.completed?.has(`${p}:${s}`) ?? false;
    },
    async getLiveAttempt() {
      return opts.live ?? null;
    },
    async createAttempt(input) {
      const a: FakeAttempt = { id: `attempt_${++seq}`, ...input };
      created.push(a);
      return { id: a.id };
    },
  };
  return { store, created };
}

const STUDY: StartTaskStudy = {
  id: "study_1",
  taskUrl: "https://decisionlab.click/split-the-loot",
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
      { studyId: "study_1", title: "Split the Loot", pricePaise: 5000n, minTimeS: 60 },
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
    },
    {
      completionId: "c2",
      studyTitle: "Trust Game",
      amountPaise: 4000n,
      verifiedAt: new Date(),
      payoutState: "created", // in-flight — NOT confirmed money
      utr: null,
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
