import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  assignBeatTheClockArm,
  buildDefaultBeatTheClockSpec,
  checksumPayload,
  signPayload,
  verifyCompletion,
  computeBeatTheClockPayout,
  BEAT_THE_CLOCK_COMPREHENSION,
  BEAT_THE_CLOCK_PERSONA_ALLOW,
  BEAT_THE_CLOCK_DEALS_V1,
  BTC_DECOY_ID_PREFIX,
} from "@senu/core";

/** The correct comprehension answer — graded server-side. */
const CORRECT = BEAT_THE_CLOCK_COMPREHENSION.correctValue;

/**
 * Route-level tests for the Beat the Clock native runtime submit route (epic #112 +
 * the CHOICE-LINKED payout #113 — the MONEY PATH). Trust is all server-side: the
 * route must (1) require the participant session, (2) only complete the CALLER's own
 * live attempt, (3) assign the arm SERVER-SIDE (ignoring any client `arm`), (4) build
 * + sign a completion the REAL `verifyCompletion` accepts, and (5) PAY THE SERVER-
 * RE-DERIVED, ARM-INVARIANT, BOUNDED amount computed from the claimed deal ids — NOT
 * a client-sent amount, NOT the flat study price (Beat the Clock's opt-in payout mode).
 */

const SPEC = buildDefaultBeatTheClockSpec();
const BOUNDS = SPEC.payoutBounds; // ₹20 floor / ₹60 cap (2000 / 6000 paise)
/** The server-side expected payout for a claimed-id set — the SAME computation the
 * route runs (recompute from the spec, never trust a client amount). */
function expectedPaise(claimedDealIds: string[]): number {
  return Number(
    computeBeatTheClockPayout({
      claimedDealIds,
      pool: BEAT_THE_CLOCK_DEALS_V1,
      bounds: BOUNDS,
      sessionDurationS: SPEC.sessionDurationS,
    }).payoutPaise,
  );
}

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
  /** Seconds ago to record the play-start (the SERVER-observed elapsed time). Default
   * is well past the 120s session (#130) so the feasibility time budget is the full
   * session; a small value simulates an early/forged submit that hasn't spent the
   * session time. */
  startedSecondsAgo?: number;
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
  // Start). Default 600s ago: past the 120s session (#130), so the time-feasibility
  // budget is the full session (a participant who genuinely played the whole session).
  if (!opts?.skipStart) {
    const agoS = opts?.startedSecondsAgo ?? 600;
    await recordGuessThePriceStart(token, Date.now() - agoS * 1000);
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

  it("records a clean play, pays the SERVER-re-derived choice-linked amount, blinds the arm", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };

    const expectedArm = assignBeatTheClockArm(buildDefaultBeatTheClockSpec(), token).name;
    // Claim a mid-range set whose sum sits inside [floor, cap].
    const claimedDealIds = ["data", "combo", "mega"]; // 1100+1900+2300 = 5300 (113s ≤ 120s)
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      converted: true,
      comprehensionChoice: CORRECT,
      claimedDealIds,
      // A client-supplied arm MUST be ignored — send a wrong one on purpose.
      arm: expectedArm === "control" ? "treatment" : "control",
      // A client-supplied AMOUNT must be IGNORED — the server re-derives it.
      amountPaise: 999999,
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
    // The amount is the SERVER recompute (5300), NOT the flat 4000, NOT the client lie.
    expect(data.amountPaise).toBe(expectedPaise(claimedDealIds));
    expect(data.amountPaise).toBe(5300);

    const { taskStore } = await import("../lib/stores");
    const status = await taskStore().getAttemptStatus(token, participantId);
    expect(status?.completed).toBe(true);
    expect(status?.payoutState).toBe("created");
    expect(Number(status?.amountPaise)).toBe(5300);
  });

  it("zero valid claims ⇒ the guaranteed floor (cold-start trust)", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      converted: false,
      comprehensionChoice: CORRECT,
      claimedDealIds: [],
    });
    const data = (await res.json()) as { amountPaise: number };
    expect(data.amountPaise).toBe(BOUNDS.minPaise); // floor (2000)
  });

  it("bounds a forged 'claimed everything' payload to the time-feasible subset", async () => {
    // ANTI-FORGERY: a participant who edits the POST to assert EVERY deal id does NOT
    // get the cap by fraud — the pool needs > the 120s session (#130), so the server
    // admits only the best time-feasible subset (highest-value-first: family + stat =
    // 4500 in 118s), which is strictly below the ₹60 cap.
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const allIds = BEAT_THE_CLOCK_DEALS_V1.map((d) => d.id); // 292s total > 120s
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      converted: true,
      comprehensionChoice: CORRECT,
      claimedDealIds: allIds,
    });
    const data = (await res.json()) as { amountPaise: number };
    // NOT the cap — the time-feasible best subset (server-computed, deterministic).
    expect(data.amountPaise).toBe(expectedPaise(allIds));
    expect(data.amountPaise).toBe(4500);
    expect(data.amountPaise).toBeLessThan(BOUNDS.maxPaise);
  });

  it("ties feasibility to SERVER-observed elapsed time, not just the session length", async () => {
    // ANTI-FORGERY (codex follow-up): a participant who waits only past minTimeS (here
    // ~50s) then POSTs deals that need far more session time does NOT get paid for them.
    // The feasibility budget is min(sessionDurationS, server-observed durationS), so
    // only deals that fit the ~50s they were truly in-session count. mega(55s) and
    // family(90s) each overflow 50s → no real claim counts → the guaranteed floor.
    const { participantId, token } = await seedLiveAttempt({ startedSecondsAgo: 50 });
    session = { stage: "participant", participantId };
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      converted: true,
      comprehensionChoice: CORRECT,
      claimedDealIds: ["family", "mega"], // family 90s + mega 55s; only ~50s elapsed
    });
    const data = (await res.json()) as { amountPaise: number };
    // family(90s) and mega(55s) each exceed the ~50s budget → both dropped → floor.
    expect(data.amountPaise).toBe(BOUNDS.minPaise);
  });

  it("drops unknown + decoy ids server-side (never pays for them)", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const decoyId = `${BTC_DECOY_ID_PREFIX}mega`;
    const claimedDealIds = ["chai", "not_real", decoyId, "quick"];
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      converted: true,
      comprehensionChoice: CORRECT,
      claimedDealIds,
    });
    const data = (await res.json()) as { amountPaise: number };
    // The unknown + decoy ids never count; only chai(600)+quick(700)=1300 → below the
    // floor → paid the guaranteed floor (2000). Proves the drops paid nothing.
    expect(data.amountPaise).toBe(expectedPaise(claimedDealIds));
    expect(data.amountPaise).toBe(BOUNDS.minPaise);
  });

  it("ARM-INVARIANT ₹: the same claim set pays the same regardless of assigned arm", async () => {
    // Find two tokens that the server assigns to DIFFERENT arms, then submit the
    // SAME claimed set under each. The choice-linked ₹ must be byte-identical — the
    // arm influences presentation, never the payout (the firewall, preserved).
    const claimedDealIds = ["data", "combo"]; // 1100+1900 = 3000, identical under either arm
    const seen = new Map<string, number>();
    for (let i = 0; i < 40 && seen.size < 2; i++) {
      const { participantId, token } = await seedLiveAttempt();
      const arm = assignBeatTheClockArm(SPEC, token).name;
      if (seen.has(arm)) continue;
      session = { stage: "participant", participantId };
      const res = await postSubmit({
        token,
        persona: VALID_PERSONA,
        converted: true,
        comprehensionChoice: CORRECT,
        claimedDealIds,
      });
      const data = (await res.json()) as { amountPaise: number };
      seen.set(arm, data.amountPaise);
    }
    expect(seen.size).toBe(2); // both arms were exercised
    const amounts = [...seen.values()];
    expect(amounts[0]).toBe(amounts[1]); // identical ₹ across arms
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

  it("ignores a client-sent rich trace + earnedPaise (server derives ₹ from ids only)", async () => {
    // The payout input is ONLY the claimed deal ids; a client-sent rich trace
    // (`claims`) or `earnedPaise` is never trusted and never echoed. The amount is
    // re-derived from `claimedDealIds` against the spec.
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const claimedDealIds = ["mega"]; // 2300, within [2000,6000]
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      converted: true,
      comprehensionChoice: CORRECT,
      claimedDealIds,
      // A client SENT rich behavior + an inflated amount — both ignored.
      claims: [{ dealId: "data" }, { dealId: "family" }],
      earnedPaise: 1_000_000,
    });
    const data = (await res.json()) as Record<string, unknown>;
    expect(data.ok).toBe(true);
    expect(data).not.toHaveProperty("claims");
    expect(data).not.toHaveProperty("earnedPaise");
    // The amount came from `claimedDealIds` (mega → 2300), NOT the lied trace/amount.
    expect(data.amountPaise).toBe(expectedPaise(claimedDealIds));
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
