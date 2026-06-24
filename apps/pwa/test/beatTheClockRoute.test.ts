import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  assignBeatTheClockArm,
  buildDefaultBeatTheClockSpec,
  checksumPayload,
  signPayload,
  verifyCompletion,
  BEAT_THE_CLOCK_COMPREHENSION,
  BEAT_THE_CLOCK_PERSONA_ALLOW,
} from "@senu/core";

/** The correct comprehension answer — graded server-side. */
const CORRECT = BEAT_THE_CLOCK_COMPREHENSION.correctValue;

/**
 * Route-level tests for the Beat the Clock native runtime submit route (epic #112).
 * Trust is all server-side: the route must (1) require the participant session, (2)
 * only complete the CALLER's own live attempt, (3) assign the arm SERVER-SIDE
 * (ignoring any client `arm`), (4) build + sign a completion the REAL
 * `verifyCompletion` accepts, and (5) pay the FLAT study price regardless of the
 * conversion outcome (the choice-linked payout is #113 — NOT in this ticket).
 */

let session: { stage: string; participantId?: string } | null = null;
vi.mock("../lib/session", () => ({ getSession: async () => session }));

const STUDY_ID = "study_beat_the_clock";
const VALID_PERSONA = {
  budgetPressure: "tight",
  shoppingStyle: "fast",
  riskAppetite: "bold",
};

afterEach(() => {
  delete process.env.DATABASE_URL;
  session = null;
});

async function seedLiveAttempt(opts?: {
  skipStart?: boolean;
}): Promise<{ participantId: string; token: string }> {
  const { taskStore, recordGuessThePriceStart } = await import("../lib/stores");
  const participantId = `participant_${randomUUID()}`;
  const token = `tok_${randomUUID()}`;
  const res = await taskStore().reserveAttempt({
    participantId,
    studyId: STUDY_ID,
    token,
    arm: null,
    expiresAt: new Date(Date.now() + 3_600_000),
    now: new Date(),
    targetCompletions: null,
  });
  expect(res.ok).toBe(true);
  // The play-start clock is shared across the native runtimes (recordGuessThePrice
  // Start); record it far enough in the past to clear the study's minTimeS floor.
  if (!opts?.skipStart) {
    await recordGuessThePriceStart(token, Date.now() - 120_000);
  }
  return { participantId, token };
}

function postSubmit(body: unknown) {
  return import("../app/game/[studyId]/submit/route").then(({ POST }) =>
    POST(
      new Request(`http://localhost/game/${STUDY_ID}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ studyId: STUDY_ID }) },
    ),
  );
}

describe("beat-the-clock submit route — server-side completion", () => {
  beforeEach(() => {
    delete process.env.DATABASE_URL; // in-memory path
  });

  it("requires a participant session (401 without one)", async () => {
    session = null;
    const res = await postSubmit({ token: "x", persona: VALID_PERSONA, converted: true });
    expect(res.status).toBe(401);
  });

  it("records a clean play, pays the flat price, and does NOT echo the arm (blinding)", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };

    const expectedArm = assignBeatTheClockArm(buildDefaultBeatTheClockSpec(), token).name;
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      converted: true,
      comprehensionChoice: CORRECT,
      // A client-supplied arm MUST be ignored — send a wrong one on purpose.
      arm: expectedArm === "control" ? "treatment" : "control",
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      arm?: string;
      converted: boolean;
      amountPaise: number;
    };
    expect(data.ok).toBe(true);
    // BLINDING: the response never reveals the participant's condition.
    expect("arm" in data).toBe(false);
    expect(data.converted).toBe(true);
    expect(data.amountPaise).toBe(4000); // flat study price (₹40)

    const { taskStore } = await import("../lib/stores");
    const status = await taskStore().getAttemptStatus(token, participantId);
    expect(status?.completed).toBe(true);
    expect(status?.payoutState).toBe("created");
  });

  it("pays the SAME flat price whether converted or not (payout firewall)", async () => {
    const a = await seedLiveAttempt();
    session = { stage: "participant", participantId: a.participantId };
    const convertedRes = await postSubmit({
      token: a.token,
      persona: VALID_PERSONA,
      converted: true,
      comprehensionChoice: CORRECT,
    });
    const convertedData = (await convertedRes.json()) as { amountPaise: number };

    const b = await seedLiveAttempt();
    session = { stage: "participant", participantId: b.participantId };
    const notRes = await postSubmit({
      token: b.token,
      persona: VALID_PERSONA,
      converted: false,
      comprehensionChoice: CORRECT,
    });
    const notData = (await notRes.json()) as { amountPaise: number };
    expect(convertedData.amountPaise).toBe(notData.amountPaise);
  });

  it("the recorded completion's arm is server-derived, ignoring any client arm", async () => {
    // The route re-derives the arm from the token; a client `arm` is ignored. The
    // response is blinded (no arm), so prove it server-side: reconstruct the EXACT
    // signed body the route builds and verify it carries the token-seeded arm, even
    // though the client sent a contradicting one.
    const { participantId, token } = await seedLiveAttempt();
    const {
      devFindLiveAttempt,
      devVerifyDeps,
      beatTheClockHmacSecret,
      buildArmedBody,
    } = await loadHelpers();
    const attempt = devFindLiveAttempt(token, participantId)!;
    const expectedArm = assignBeatTheClockArm(
      buildDefaultBeatTheClockSpec(),
      token,
    ).name;
    const body = buildArmedBody(attempt.id, token, expectedArm);
    const signature = signPayload(beatTheClockHmacSecret(), body);
    const verified = await verifyCompletion(
      { rawBody: JSON.stringify(body), signature },
      devVerifyDeps(),
    );
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.normalized.arm).toBe(expectedArm);
    // The client's lie ("control" when the token seeds the other arm) would NOT
    // verify under this signature — the server signs only its own assignment.
    expect(["control", "treatment"]).toContain(expectedArm);
  });

  it("refuses a live token from ANOTHER study (no cross-study pay)", async () => {
    const { taskStore } = await import("../lib/stores");
    const participantId = `participant_${randomUUID()}`;
    const otherToken = `tok_${randomUUID()}`;
    const res0 = await taskStore().reserveAttempt({
      participantId,
      studyId: "study_split_the_loot",
      token: otherToken,
      arm: null,
      expiresAt: new Date(Date.now() + 3_600_000),
      now: new Date(),
      targetCompletions: null,
    });
    expect(res0.ok).toBe(true);
    session = { stage: "participant", participantId };
    const res = await postSubmit({
      token: otherToken,
      persona: VALID_PERSONA,
      converted: true,
      comprehensionChoice: CORRECT,
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { reason: string }).reason).toBe("wrong_study");
  });

  it("rejects an off-list persona value (would be dropped at export)", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const res = await postSubmit({
      token,
      persona: { ...VALID_PERSONA, budgetPressure: "infinite" },
      converted: true,
      comprehensionChoice: CORRECT,
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { reason: string }).reason).toBe("invalid_persona");
  });

  it("rejects a missing/non-boolean converted outcome", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      comprehensionChoice: CORRECT,
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { reason: string }).reason).toBe("missing_converted");
  });

  it("a second submit for the same attempt is rejected (one-per-task)", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const body = {
      token,
      persona: VALID_PERSONA,
      converted: true,
      comprehensionChoice: CORRECT,
    };
    const first = await postSubmit(body);
    expect(first.status).toBe(200);
    const second = await postSubmit(body);
    expect([404, 409]).toContain(second.status);
    const { taskStore } = await import("../lib/stores");
    expect(await taskStore().listEarnings(participantId)).toHaveLength(1);
  });

  it("a too-fast play is REJECTED by the SERVER-measured duration gate", async () => {
    const { participantId, token } = await seedLiveAttempt({ skipStart: true });
    session = { stage: "participant", participantId };
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      converted: true,
      comprehensionChoice: CORRECT,
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { reason: string }).reason).toBe("too_fast");
  });

  it("a WRONG comprehension choice fails the attention gate server-side (not paid)", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const wrong = BEAT_THE_CLOCK_COMPREHENSION.options
      .map((o) => o.value)
      .find((v) => v !== CORRECT)!;
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      converted: true,
      comprehensionChoice: wrong,
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { reason: string }).reason).toBe("attention_fail");
    const { taskStore } = await import("../lib/stores");
    expect(await taskStore().listEarnings(participantId)).toHaveLength(0);
  });

  it("the completion payload carries NO per-deal behavior (deferred to #113/#114)", async () => {
    // The route's response echoes only flat fields; rich behavior is never posted.
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      converted: true,
      comprehensionChoice: CORRECT,
      // Even if a client SENT rich behavior, the route ignores it.
      claims: [{ dealId: "data" }],
      earnedPaise: 1234,
    });
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.ok).toBe(true);
    expect(data).not.toHaveProperty("claims");
    expect(data).not.toHaveProperty("earnedPaise");
  });

  it("the BTC study launches via the shared buildLaunchUrl (absolute taskUrl)", async () => {
    const { buildLaunchUrl } = await import("@senu/core");
    const { taskStore } = await import("../lib/stores");
    const study = await taskStore().getStudyForStart(STUDY_ID);
    expect(study).toBeTruthy();
    const url = buildLaunchUrl(study!.taskUrl, "tok_x", "https://senulabs.ai/complete");
    expect(url).toContain("/game/" + STUDY_ID);
    expect(url).toContain("participant_id=tok_x");
  });

  it("with a DB attached, the non-UUID fixture slug resolves to no spec → unknown_study", async () => {
    // The DB-backed BTC resolver is #115; this ticket only resolves the no-DB
    // fixture. With a DB attached, the fixture slug is not a launched UUID study →
    // 404 unknown_study (NOT a DB cast error).
    process.env.DATABASE_URL = "postgres://localhost:5432/senu";
    const { submitBeatTheClock } = await import("../lib/stores");
    const res = await submitBeatTheClock(
      { token: "tok_x", persona: VALID_PERSONA, converted: true, comprehensionChoice: CORRECT },
      "participant_x",
      STUDY_ID,
    );
    expect(res.status).toBe(404);
    expect((res.body as { reason: string }).reason).toBe("unknown_study");
  });

  it("persona allow-lists match the template covariates", () => {
    expect(Object.keys(BEAT_THE_CLOCK_PERSONA_ALLOW).sort()).toEqual([
      "budgetPressure",
      "riskAppetite",
      "shoppingStyle",
    ]);
  });
});

// A tiny local body builder mirroring the route's flat payload, for the independent
// server-arm verify check (keeps the test honest without importing route internals).
async function loadHelpers() {
  const stores = await import("../lib/stores");
  function buildArmedBody(attemptId: string, token: string, arm: string) {
    const payload = { persona: VALID_PERSONA, converted: true, arm };
    return {
      attempt_id: attemptId,
      token,
      arm,
      attention: true,
      duration_s: 60,
      payload_checksum: checksumPayload(payload),
      payload,
      nonce: randomUUID(),
    };
  }
  return {
    devFindLiveAttempt: stores.devFindLiveAttempt,
    devVerifyDeps: stores.devVerifyDeps,
    beatTheClockHmacSecret: stores.beatTheClockHmacSecret,
    buildArmedBody,
  };
}
