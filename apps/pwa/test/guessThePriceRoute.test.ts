import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  assignArm,
  buildDefaultGuessThePriceSpec,
  checksumPayload,
  signPayload,
  verifyCompletion,
  GUESS_THE_PRICE_COMPREHENSION,
  GUESS_THE_PRICE_PERSONA_ALLOW,
} from "@senu/core";

/** The correct comprehension answer — graded server-side. */
const CORRECT = GUESS_THE_PRICE_COMPREHENSION.correctValue;

/**
 * Route-level tests for the Study-Studio "Guess the Price" native runtime submit
 * route (epic #87, build 3/5). The runtime's trust is all server-side: the route
 * must (1) require the participant session, (2) only complete the CALLER's own
 * live attempt, (3) assign the arm SERVER-SIDE (ignoring any client `arm`), (4)
 * build + sign a completion that the REAL `verifyCompletion` accepts, and (5)
 * record it — paying the flat study price regardless of the buy/keep choice.
 */

// Mutable session the mocked getSession returns.
let session: { stage: string; participantId?: string } | null = null;
vi.mock("../lib/session", () => ({ getSession: async () => session }));

const STUDY_ID = "study_guess_the_price";
const VALID_PERSONA = {
  price_sensitivity: "high",
  category_familiarity: "familiar",
  bid_direction: "over",
};

afterEach(() => {
  delete process.env.DATABASE_URL;
  session = null;
});

async function seedLiveAttempt(opts?: {
  /** Skip recording the server-side play-start (to test the too-fast path). */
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
  // Record the SERVER-SIDE play-start far enough in the past that the duration
  // clears the study's minTimeS floor (the page does this on load). The submit
  // measures duration from this server clock — never from client JSON.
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

describe("guess-the-price submit route — server-side completion", () => {
  beforeEach(() => {
    delete process.env.DATABASE_URL; // in-memory path
  });

  it("requires a participant session (401 without one)", async () => {
    session = null;
    const res = await postSubmit({ token: "x", persona: VALID_PERSONA, bought: true });
    expect(res.status).toBe(401);
  });

  it("records a clean play, pays the flat price, and emits the SERVER-assigned arm", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };

    // The arm the server WILL assign from this token (deterministic).
    const expectedArm = assignArm(buildDefaultGuessThePriceSpec(), token).name;

    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      bought: true,
      comprehensionChoice: CORRECT,
      // A client-supplied arm MUST be ignored — send the wrong one on purpose.
      arm: expectedArm === "calm" ? "urgent" : "calm",
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      arm: string;
      amountPaise: number;
    };
    expect(data.ok).toBe(true);
    // The recorded arm is the SERVER's assignment, not the client's lie.
    expect(data.arm).toBe(expectedArm);
    // The flat study price (₹40) — independent of `bought`.
    expect(data.amountPaise).toBe(4000);

    const { taskStore } = await import("../lib/stores");
    const status = await taskStore().getAttemptStatus(token, participantId);
    expect(status?.completed).toBe(true);
    expect(status?.payoutState).toBe("created"); // never payout-green in dev
  });

  it("pays the SAME flat price whether the participant buys or skips (payout firewall)", async () => {
    const a = await seedLiveAttempt();
    session = { stage: "participant", participantId: a.participantId };
    const boughtRes = await postSubmit({
      token: a.token,
      persona: VALID_PERSONA,
      bought: true,
      comprehensionChoice: CORRECT,
    });
    const boughtData = (await boughtRes.json()) as { amountPaise: number };

    const b = await seedLiveAttempt();
    session = { stage: "participant", participantId: b.participantId };
    const keptRes = await postSubmit({
      token: b.token,
      persona: VALID_PERSONA,
      bought: false,
      comprehensionChoice: CORRECT,
    });
    const keptData = (await keptRes.json()) as { amountPaise: number };

    expect(boughtData.amountPaise).toBe(keptData.amountPaise);
  });

  it("refuses a live token from ANOTHER study (no cross-study pay)", async () => {
    // Seed a live attempt for a DIFFERENT study, then POST it to the GTP route.
    const { taskStore } = await import("../lib/stores");
    const participantId = `participant_${randomUUID()}`;
    const otherToken = `tok_${randomUUID()}`;
    const res0 = await taskStore().reserveAttempt({
      participantId,
      studyId: "study_split_the_loot", // NOT the GTP study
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
      bought: true,
      comprehensionChoice: CORRECT,
    });
    expect(res.status).toBe(404);
    const data = (await res.json()) as { reason: string };
    expect(data.reason).toBe("wrong_study");
    // The other study was NOT completed/paid.
    const earnings = await taskStore().listEarnings(participantId);
    expect(earnings).toHaveLength(0);
  });

  it("rejects an off-list persona value (would be dropped at export)", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const res = await postSubmit({
      token,
      persona: { ...VALID_PERSONA, price_sensitivity: "extreme" },
      bought: true,
      comprehensionChoice: CORRECT,
    });
    expect(res.status).toBe(400);
    const data = (await res.json()) as { reason: string };
    expect(data.reason).toBe("invalid_persona");
  });

  it("a second submit for the same attempt is rejected (one-per-task)", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const body = {
      token,
      persona: VALID_PERSONA,
      bought: true,
      comprehensionChoice: CORRECT,
    };
    const first = await postSubmit(body);
    expect(first.status).toBe(200);
    // After completion the attempt is no longer `issued` → it's not a LIVE attempt
    // anymore, so a re-submit is refused (404). A concurrent race would instead hit
    // the duplicate guard (409); either way exactly ONE completion is recorded.
    const second = await postSubmit(body);
    expect([404, 409]).toContain(second.status);

    const { taskStore } = await import("../lib/stores");
    const earnings = await taskStore().listEarnings(participantId);
    expect(earnings).toHaveLength(1);
  });

  it("the route's signed completion verifies under the REAL verifyCompletion path", async () => {
    // Independent reconstruction: build the body the route builds (same persona,
    // bought, server-assigned arm) and prove it verifies with the dev secret. This
    // mirrors the canonical contract the route satisfies, end to end.
    const { participantId, token } = await seedLiveAttempt();
    const {
      devFindLiveAttempt,
      devVerifyDeps,
      guessThePriceHmacSecret,
      buildArmedBody,
    } = await loadHelpers();
    const attempt = devFindLiveAttempt(token, participantId)!;
    const arm = assignArm(buildDefaultGuessThePriceSpec(), token).name;
    const body = buildArmedBody(attempt.id, token, arm);
    const signature = signPayload(guessThePriceHmacSecret(), body);
    const verified = await verifyCompletion(
      { rawBody: JSON.stringify(body), signature },
      devVerifyDeps(),
    );
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.normalized.arm).toBe(arm);
  });

  it("a too-fast play is REJECTED by the SERVER-measured duration gate (direct POST)", async () => {
    // No server play-start recorded (a direct POST that never loaded the page) →
    // server-measured duration is 0 → the `too_fast` HARD gate rejects. The client
    // cannot supply a duration, so it cannot dodge this.
    const { participantId, token } = await seedLiveAttempt({ skipStart: true });
    session = { stage: "participant", participantId };
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      bought: true,
      comprehensionChoice: CORRECT,
    });
    expect(res.status).toBe(422);
    const data = (await res.json()) as { reason: string };
    expect(data.reason).toBe("too_fast");
    const { taskStore } = await import("../lib/stores");
    const earnings = await taskStore().listEarnings(participantId);
    expect(earnings).toHaveLength(0);
  });

  it("a WRONG comprehension choice fails the attention gate server-side (not paid)", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const wrong = GUESS_THE_PRICE_COMPREHENSION.options
      .map((o) => o.value)
      .find((v) => v !== CORRECT)!;
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      bought: true,
      // The client asserts nothing — it sends only the raw choice; the SERVER
      // grades it. A wrong choice → attention_fail, even if a hacked client lied.
      comprehensionChoice: wrong,
    });
    expect(res.status).toBe(422);
    const data = (await res.json()) as { reason: string };
    expect(data.reason).toBe("attention_fail");
    const { taskStore } = await import("../lib/stores");
    const earnings = await taskStore().listEarnings(participantId);
    expect(earnings).toHaveLength(0);
  });

  it("the GTP study launches via the shared buildLaunchUrl (absolute taskUrl)", async () => {
    const { buildLaunchUrl } = await import("@senu/core");
    const { taskStore } = await import("../lib/stores");
    const studies = await taskStore().listAvailableStudies(
      `participant_${randomUUID()}`,
    );
    const gtp = studies.find((s) => s.studyId === STUDY_ID);
    expect(gtp, "GTP study is in the in-memory list").toBeTruthy();
    // The crux: a relative taskUrl would throw `new URL(...)` inside buildLaunchUrl.
    const study = await taskStore().getStudyForStart(STUDY_ID);
    expect(study).toBeTruthy();
    const url = buildLaunchUrl(study!.taskUrl, "tok_x", "https://senulabs.ai/complete");
    expect(url).toContain("/game/" + STUDY_ID);
    expect(url).toContain("participant_id=tok_x");
  });

  it("with a DB attached, a non-UUID / unknown study 404s as unknown_study (PR5 DB launch)", async () => {
    // PR 5/5 discharges the PR3 `runtime_unavailable` deferral: the runtime now has
    // a real DB-backed path. A study id that isn't a launched UUID study (here the
    // fixture slug — not a UUID) resolves to no spec → 404 unknown_study, NOT a 503
    // and NOT a DB cast error (the repo guards a non-UUID id before querying).
    process.env.DATABASE_URL = "postgres://localhost:5432/senu";
    const { submitGuessThePrice } = await import("../lib/stores");
    const res = await submitGuessThePrice(
      {
        token: "tok_x",
        persona: VALID_PERSONA,
        bought: true,
        comprehensionChoice: CORRECT,
      },
      "participant_x",
      STUDY_ID,
    );
    expect(res.status).toBe(404);
    expect((res.body as { reason: string }).reason).toBe("unknown_study");
  });

  it("persona allow-lists are the export-schema covariate values", () => {
    expect(Object.keys(GUESS_THE_PRICE_PERSONA_ALLOW).sort()).toEqual([
      "bid_direction",
      "category_familiarity",
      "price_sensitivity",
    ]);
  });
});

// A tiny local body builder mirroring the route's payload, for the independent
// verify check (keeps the test honest without importing route internals).
async function loadHelpers() {
  const stores = await import("../lib/stores");
  function buildArmedBody(attemptId: string, token: string, arm: string) {
    const payload = { persona: VALID_PERSONA, bought: true, arm };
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
    guessThePriceHmacSecret: stores.guessThePriceHmacSecret,
    buildArmedBody,
  };
}
