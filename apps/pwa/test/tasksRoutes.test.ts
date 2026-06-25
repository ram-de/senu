import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EarningEntry, TaskCard } from "@senu/core";

/**
 * Route-level gate tests for the task-play API (build #3). We mock the session +
 * store seams so the test asserts the ROUTE's contract: a participant session is
 * required, the right status codes come back, and the start/status/list/earnings
 * handlers delegate to the core logic. The core logic itself is covered by
 * @senu/core's startTask.test.ts.
 */

// --- mocks ----------------------------------------------------------------

let session: { stage: string; phone: string; participantId?: string } | null =
  null;

vi.mock("../lib/session", () => ({
  getSession: async () => session,
}));

const fakeStore = {
  getStudyForStart: vi.fn(),
  hasCompletedStudy: vi.fn(async () => false),
  getLiveAttempt: vi.fn(async () => null),
  reserveAttempt: vi.fn(
    async (input: {
      token: string;
      expiresAt: Date;
    }): Promise<
      | {
          ok: true;
          id: string;
          token: string;
          expiresAt: Date;
          reused: boolean;
          taskUrl: string;
        }
      | { ok: false; reason: "study_full" }
    > => ({
      ok: true,
      id: "attempt_1",
      token: input.token,
      expiresAt: input.expiresAt,
      reused: false,
      taskUrl: "https://decisionlab.click/x",
    }),
  ),
  getAttemptStatus: vi.fn(),
  listAvailableStudies: vi.fn(async (): Promise<TaskCard[]> => []),
  listEarnings: vi.fn(async (): Promise<EarningEntry[]> => []),
};

// The §8 v0 targeting filter (#47) reads only listProfiles + getLatestTargetingSpec.
// Default: no profiles, no specs → the filter is a no-op (all cards pass), so the
// existing list assertions hold. A study's spec can be set per-test on this map.
const fakeSpecs = new Map<string, unknown>();
const fakeQualityStore = {
  listProfiles: vi.fn(async () => []),
  getLatestTargetingSpec: vi.fn(async (studyId: string) =>
    (fakeSpecs.get(studyId) as never) ?? null,
  ),
};

vi.mock("../lib/stores", () => ({
  taskStore: () => fakeStore,
  qualityStore: () => fakeQualityStore,
}));

import { POST as startPost } from "../app/api/tasks/[studyId]/start/route.js";
import { GET as statusGet } from "../app/api/tasks/status/route.js";
import { GET as listGet } from "../app/api/tasks/list/route.js";
import { GET as earningsGet } from "../app/api/earnings/route.js";

const PARTICIPANT = { stage: "participant", phone: "+91", participantId: "p1" };

beforeEach(() => {
  session = null;
  vi.clearAllMocks();
  fakeStore.hasCompletedStudy.mockResolvedValue(false);
  fakeStore.getLiveAttempt.mockResolvedValue(null);
  fakeStore.reserveAttempt.mockImplementation(
    async (input: { token: string; expiresAt: Date }) => ({
      ok: true as const,
      id: "attempt_1",
      token: input.token,
      expiresAt: input.expiresAt,
      reused: false,
      taskUrl: "https://decisionlab.click/x",
    }),
  );
  fakeStore.listAvailableStudies.mockResolvedValue([]);
  fakeStore.listEarnings.mockResolvedValue([]);
  fakeSpecs.clear();
  fakeQualityStore.listProfiles.mockResolvedValue([]);
});

function startCtx(studyId: string) {
  return { params: Promise.resolve({ studyId }) };
}

describe("POST /api/tasks/[studyId]/start", () => {
  it("401s without a participant session", async () => {
    session = { stage: "verified", phone: "+91" }; // not yet a participant
    const res = await startPost(new Request("http://x"), startCtx("study_1"));
    expect(res.status).toBe(401);
  });

  it("issues a token (200) for a participant, with the expiry + launch URL", async () => {
    session = PARTICIPANT;
    fakeStore.getStudyForStart.mockResolvedValue({
      id: "study_1",
      taskUrl: "https://decisionlab.click/x",
      targetCompletions: null,
      lockedAt: null,
    });
    const res = await startPost(new Request("http://x"), startCtx("study_1"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.token).toMatch(/^senu_/);
    expect(typeof body.expiresAt).toBe("string");
    expect(body.launchUrl).toContain("participant_id=");
  });

  it("404s for a study that doesn't exist", async () => {
    session = PARTICIPANT;
    fakeStore.getStudyForStart.mockResolvedValue(null);
    const res = await startPost(new Request("http://x"), startCtx("nope"));
    expect(res.status).toBe(404);
  });

  it("409s a study the participant has already completed (no double-start)", async () => {
    session = PARTICIPANT;
    fakeStore.getStudyForStart.mockResolvedValue({
      id: "study_1",
      taskUrl: "https://decisionlab.click/x",
      targetCompletions: null,
      lockedAt: null,
    });
    fakeStore.hasCompletedStudy.mockResolvedValue(true);
    const res = await startPost(new Request("http://x"), startCtx("study_1"));
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.reason).toBe("already_completed");
    expect(fakeStore.reserveAttempt).not.toHaveBeenCalled();
  });

  it("409s with study_full when the budget cap is reached (no work done)", async () => {
    session = PARTICIPANT;
    fakeStore.getStudyForStart.mockResolvedValue({
      id: "study_1",
      taskUrl: "https://decisionlab.click/x",
      targetCompletions: 2,
      lockedAt: null,
    });
    // The atomic reservation refuses — the study is full.
    fakeStore.reserveAttempt.mockResolvedValue({
      ok: false,
      reason: "study_full",
    });
    const res = await startPost(new Request("http://x"), startCtx("study_1"));
    const body = await res.json();
    expect(res.status).toBe(409);
    expect(body.reason).toBe("study_full");
  });
});

describe("GET /api/tasks/status", () => {
  it("401s without a participant session", async () => {
    const res = await statusGet(new Request("http://x/api/tasks/status?token=t"));
    expect(res.status).toBe(401);
  });

  it("returns status + payout state for a known token; confirmed=false for non-paid", async () => {
    session = PARTICIPANT;
    fakeStore.getAttemptStatus.mockResolvedValue({
      attemptStatus: "completed",
      completed: true,
      amountPaise: 5000n,
      payoutState: "created",
    });
    const res = await statusGet(
      new Request("http://x/api/tasks/status?token=known"),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.completed).toBe(true);
    expect(body.payoutState).toBe("created");
    // created != paid → NOT payout-green (§9).
    expect(body.confirmed).toBe(false);
  });

  it("confirmed=true only when the payout state is paid", async () => {
    session = PARTICIPANT;
    fakeStore.getAttemptStatus.mockResolvedValue({
      attemptStatus: "completed",
      completed: true,
      amountPaise: 5000n,
      payoutState: "paid",
    });
    const res = await statusGet(
      new Request("http://x/api/tasks/status?token=known"),
    );
    const body = await res.json();
    expect(body.confirmed).toBe(true);
  });
});

describe("GET /api/tasks/list", () => {
  it("401s without a participant session", async () => {
    const res = await listGet();
    expect(res.status).toBe(401);
  });

  it("returns available tasks with a formatted reward + a full flag", async () => {
    session = PARTICIPANT;
    fakeStore.listAvailableStudies.mockResolvedValue([
      {
        studyId: "study_1",
        title: "Split the Loot",
        pricePaise: 5000n,
        bonusPaise: 2000n,
        minTimeS: 60,
        full: false,
      },
      {
        studyId: "study_2",
        title: "Full Study",
        pricePaise: 5000n,
        bonusPaise: 0n,
        minTimeS: 60,
        full: true,
      },
    ]);
    const res = await listGet();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.tasks).toHaveLength(2);
    expect(body.tasks[0].rewardFormatted).toBe("₹50.00");
    expect(body.tasks[0].full).toBe(false);
    // The effort-bonus is surfaced up front (founder ask): formatted when present,
    // null when the study has none — the client shows the chip only when set.
    expect(body.tasks[0].bonusPaise).toBe(2000);
    expect(body.tasks[0].bonusFormatted).toBe("₹20.00");
    expect(body.tasks[1].bonusPaise).toBe(0);
    expect(body.tasks[1].bonusFormatted).toBeNull();
    // A full study is flagged so the client greys it / shows "Full".
    expect(body.tasks[1].full).toBe(true);
  });

  it("serializes the variable-payout RANGE for a BTC study, and omits it (flat) otherwise (#129)", async () => {
    session = PARTICIPANT;
    fakeStore.listAvailableStudies.mockResolvedValue([
      {
        studyId: "btc_study",
        title: "Beat the Clock",
        pricePaise: 2000n,
        bonusPaise: 0n,
        rewardMinPaise: 2000n,
        rewardMaxPaise: 6000n,
        minTimeS: 300,
        full: false,
      },
      {
        studyId: "flat_study",
        title: "Split the Loot",
        pricePaise: 5000n,
        bonusPaise: 2000n,
        minTimeS: 60,
        full: false,
      },
    ]);
    const res = await listGet();
    const body = await res.json();
    expect(res.status).toBe(200);

    // BTC study: variablePayout + floor (= pricePaise) + cap, formatted.
    const btc = body.tasks.find((t: { studyId: string }) => t.studyId === "btc_study");
    expect(btc.variablePayout).toBe(true);
    expect(btc.rewardMinPaise).toBe(2000);
    expect(btc.rewardMaxPaise).toBe(6000);
    expect(btc.rewardMinFormatted).toBe("₹20.00");
    expect(btc.rewardMaxFormatted).toBe("₹60.00");
    // The flat reward stays the floor (back-compat with the existing chip).
    expect(btc.rewardFormatted).toBe("₹20.00");

    // Flat study: NO range keys at all — the payload is byte-identical to before
    // (#129 guardrail). The client renders the existing flat chip unchanged because
    // `variablePayout` is absent (falsy).
    const flat = body.tasks.find((t: { studyId: string }) => t.studyId === "flat_study");
    expect(flat).not.toHaveProperty("variablePayout");
    expect(flat).not.toHaveProperty("rewardMinPaise");
    expect(flat).not.toHaveProperty("rewardMaxPaise");
    expect(flat).not.toHaveProperty("rewardMinFormatted");
    expect(flat).not.toHaveProperty("rewardMaxFormatted");
    expect(flat.rewardFormatted).toBe("₹50.00");
  });

  it("applies the §8 v0 targeting filter: a study the participant fails is dropped (#47)", async () => {
    session = PARTICIPANT;
    fakeStore.listAvailableStudies.mockResolvedValue([
      {
        studyId: "spec_study",
        title: "Spec'd Study",
        pricePaise: 5000n,
        bonusPaise: 0n,
        minTimeS: 60,
        full: false,
      },
      {
        studyId: "open_study",
        title: "Open Study",
        pricePaise: 4000n,
        bonusPaise: 0n,
        minTimeS: 60,
        full: false,
      },
    ]);
    // The participant is BELOW the required protocol_adherence threshold (nEff≥3).
    fakeQualityStore.listProfiles.mockResolvedValue([
      {
        participantId: "p1",
        dimension: "protocol_adherence",
        mean: 0.3,
        confidence: 0,
        alpha: 0.3 * 7,
        beta: 7 - 0.3 * 7, // total 7 → nEff 5
        traitMean: null,
        recentMean: null,
        lastObservedAt: null,
        sourceMix: {},
      },
    ] as never);
    fakeSpecs.set("spec_study", {
      id: "spec_1",
      studyId: "spec_study",
      specVersion: 1,
      qualityWeights: {},
      minimums: { protocol_adherence: 0.45 },
      quotas: {},
      explorationRate: 0,
      createdAt: new Date(),
    });
    const res = await listGet();
    const body = await res.json();
    expect(res.status).toBe(200);
    // The spec'd study is filtered out; the un-spec'd one remains.
    expect(body.tasks.map((t: { studyId: string }) => t.studyId)).toEqual([
      "open_study",
    ]);
  });
});

describe("GET /api/earnings", () => {
  it("401s without a participant session", async () => {
    const res = await earningsGet();
    expect(res.status).toBe(401);
  });

  it("totals from the ledger/payout rows; payout-green only on paid money (§9)", async () => {
    session = PARTICIPANT;
    fakeStore.listEarnings.mockResolvedValue([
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
        payoutState: "created",
        utr: null,
        bonus: null,
      },
    ]);
    const res = await earningsGet();
    const body = await res.json();
    expect(res.status).toBe(200);
    // total earned = 9000 paise; confirmed (paid only) = 5000 paise.
    expect(body.totalEarnedPaise).toBe(9000);
    expect(body.totalConfirmedPaise).toBe(5000);
    expect(body.entries[0].confirmed).toBe(true); // paid
    expect(body.entries[1].confirmed).toBe(false); // created — NOT green
  });
});
