import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  assignBatteryItemArm,
  buildBatteryPayload,
  buildDefaultBatterySpec,
  batteryItemOutcome,
  resolveBatteryItemView,
  checksumPayload,
  signPayload,
  verifyCompletion,
  BATTERY_TOP_LEVEL_ARM,
  COUNTER_INTUITION_BATTERY_COMPREHENSION,
  COUNTER_INTUITION_BATTERY_ITEMS_V1,
} from "@senu/core";

/**
 * Route-level tests for the Counter-Intuition Battery native runtime submit route
 * (epic #98, build B/3). The runtime's trust is all server-side: the route must
 * (1) require the participant session, (2) only complete the CALLER's own live
 * attempt, (3) assign EACH item's arm SERVER-SIDE (ignoring any client arm), (4)
 * build + sign an N-outcome completion the REAL `verifyCompletion` accepts under
 * the constant `battery` top-level arm, and (5) record it — paying the flat study
 * price regardless of the per-item choices.
 */

let session: { stage: string; participantId?: string } | null = null;
vi.mock("../lib/session", () => ({ getSession: async () => session }));

const STUDY_ID = "study_counter_intuition_battery";
const VALID_PERSONA = {
  risk_appetite: "high",
  shopping_frequency: "often",
  language_preference: "tamil",
};
const CORRECT = COUNTER_INTUITION_BATTERY_COMPREHENSION.correctValue;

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
  if (!opts?.skipStart) {
    await recordGuessThePriceStart(token, Date.now() - 120_000);
  }
  return { participantId, token };
}

/** Build the per-item outcomes the CLIENT would post: for each item, the value of
 * the FIRST choice the server-assigned arm offers (a valid on-menu value). */
function clientOutcomes(token: string) {
  return COUNTER_INTUITION_BATTERY_ITEMS_V1.map((item) => {
    const arm = assignBatteryItemArm(token, item.id);
    const value = resolveBatteryItemView(item, arm).choices[0]!.value;
    return { item_id: item.id, value };
  });
}

function postSubmit(body: unknown, studyId = STUDY_ID) {
  return import("../app/game/[studyId]/submit/route").then(({ POST }) =>
    POST(
      new Request(`http://localhost/game/${studyId}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ studyId }) },
    ),
  );
}

describe("counter-intuition battery submit route — server-side N-outcome completion", () => {
  beforeEach(() => {
    delete process.env.DATABASE_URL; // in-memory path
  });

  it("requires a participant session (401 without one)", async () => {
    session = null;
    const res = await postSubmit({
      token: "x",
      persona: VALID_PERSONA,
      comprehensionChoice: CORRECT,
      outcomes: [],
    });
    expect(res.status).toBe(401);
  });

  it("records a clean play, pays the flat price, and signs under the `battery` arm", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };

    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      comprehensionChoice: CORRECT,
      outcomes: clientOutcomes(token),
      // A client-supplied top-level arm MUST be ignored.
      arm: "definitely-not-battery",
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      arm: string;
      itemCount: number;
      amountPaise: number;
    };
    expect(data.ok).toBe(true);
    expect(data.arm).toBe(BATTERY_TOP_LEVEL_ARM);
    expect(data.itemCount).toBe(6);
    expect(data.amountPaise).toBe(4000);

    const { taskStore } = await import("../lib/stores");
    const status = await taskStore().getAttemptStatus(token, participantId);
    expect(status?.completed).toBe(true);
    expect(status?.payoutState).toBe("created");
  });

  it("ignores a client-submitted PER-ITEM arm — the server re-derives each arm from the token", async () => {
    // The client cannot influence assignment: it sends only {item_id, value}; even
    // if it appended an `arm`, the route strips it (route only reads item_id+value).
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const outcomes = clientOutcomes(token).map((o) => ({
      ...o,
      arm: "treatment", // a lie the route must ignore
    }));
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      comprehensionChoice: CORRECT,
      outcomes,
    });
    expect(res.status).toBe(200);
  });

  it("the route's signed N-outcome completion verifies under the REAL verifyCompletion", async () => {
    // Independent reconstruction: build the body the route builds and prove it
    // verifies with the dev secret — the canonical contract, end to end.
    const { participantId, token } = await seedLiveAttempt();
    const {
      devFindLiveAttempt,
      devVerifyDeps,
      counterIntuitionBatteryHmacSecret,
    } = await import("../lib/stores");
    const attempt = devFindLiveAttempt(token, participantId)!;
    const spec = buildDefaultBatterySpec();
    const items = spec.items.map((item) => {
      const arm = assignBatteryItemArm(token, item.id);
      const value = resolveBatteryItemView(item, arm).choices[0]!.value;
      // A preference item carries NO arm (single condition); an AB item does.
      return {
        id: item.id,
        ...(item.kind === "ab" ? { arm } : {}),
        outcome: batteryItemOutcome(item.id, value),
      };
    });
    const payload = buildBatteryPayload({ persona: VALID_PERSONA, items });
    const body = {
      attempt_id: attempt.id,
      token,
      arm: BATTERY_TOP_LEVEL_ARM,
      attention: true,
      duration_s: 90,
      payload_checksum: checksumPayload(payload),
      payload,
      nonce: randomUUID(),
    };
    const signature = signPayload(counterIntuitionBatteryHmacSecret(), body);
    const verified = await verifyCompletion(
      { rawBody: JSON.stringify(body), signature },
      devVerifyDeps(),
    );
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.normalized.arm).toBe(BATTERY_TOP_LEVEL_ARM);
    // The per-item arms ride the payload, not the top-level arm. SCORED (AB) items
    // carry an allow-listed arm; FORWARD (preference) items carry NO arm (no
    // condition) — matching the v2 export schema (`<id>.outcome` only).
    const rp = verified.normalized.rawPayload as {
      items: Record<string, { arm?: string; outcome: boolean }>;
    };
    for (const item of spec.items) {
      const block = rp.items[item.id]!;
      expect(typeof block.outcome).toBe("boolean");
      if (item.kind === "ab") {
        expect(["control", "treatment"]).toContain(block.arm);
      } else {
        expect(block.arm).toBeUndefined();
      }
    }
  });

  it("rejects an off-menu item value (would record an off-menu outcome) → 400", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const outcomes = clientOutcomes(token);
    outcomes[0] = { item_id: outcomes[0]!.item_id, value: "not_a_real_choice" };
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      comprehensionChoice: CORRECT,
      outcomes,
    });
    expect(res.status).toBe(400);
    const data = (await res.json()) as { reason: string };
    expect(data.reason).toBe("invalid_outcomes");
    const { taskStore } = await import("../lib/stores");
    expect(await taskStore().listEarnings(participantId)).toHaveLength(0);
  });

  it("rejects an off-list persona value (would be dropped at export) → 400", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const res = await postSubmit({
      token,
      persona: { ...VALID_PERSONA, risk_appetite: "reckless" },
      comprehensionChoice: CORRECT,
      outcomes: clientOutcomes(token),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).reason).toBe("invalid_persona");
  });

  it("a WRONG comprehension choice fails the attention gate server-side (not paid)", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const wrong = COUNTER_INTUITION_BATTERY_COMPREHENSION.options
      .map((o) => o.value)
      .find((v) => v !== CORRECT)!;
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      comprehensionChoice: wrong,
      outcomes: clientOutcomes(token),
    });
    expect(res.status).toBe(422);
    expect((await res.json()).reason).toBe("attention_fail");
    const { taskStore } = await import("../lib/stores");
    expect(await taskStore().listEarnings(participantId)).toHaveLength(0);
  });

  it("a too-fast play is REJECTED by the SERVER-measured duration gate (direct POST)", async () => {
    const { participantId, token } = await seedLiveAttempt({ skipStart: true });
    session = { stage: "participant", participantId };
    const res = await postSubmit({
      token,
      persona: VALID_PERSONA,
      comprehensionChoice: CORRECT,
      outcomes: clientOutcomes(token),
    });
    expect(res.status).toBe(422);
    expect((await res.json()).reason).toBe("too_fast");
  });

  it("refuses a live token from ANOTHER study (no cross-study pay)", async () => {
    const { taskStore } = await import("../lib/stores");
    const participantId = `participant_${randomUUID()}`;
    const otherToken = `tok_${randomUUID()}`;
    const res0 = await taskStore().reserveAttempt({
      participantId,
      studyId: "study_guess_the_price", // NOT the battery study
      token: otherToken,
      arm: null,
      expiresAt: new Date(Date.now() + 3_600_000),
      now: new Date(),
      targetCompletions: null,
    });
    expect(res0.ok).toBe(true);
    session = { stage: "participant", participantId };
    // POST it to the BATTERY route — the battery study resolves, but the token's
    // attempt is for another study → wrong_study.
    const res = await postSubmit({
      token: otherToken,
      persona: VALID_PERSONA,
      comprehensionChoice: CORRECT,
      outcomes: clientOutcomes(otherToken),
    });
    expect(res.status).toBe(404);
    expect((await res.json()).reason).toBe("wrong_study");
  });

  it("a second submit for the same attempt is rejected (one-per-task)", async () => {
    const { participantId, token } = await seedLiveAttempt();
    session = { stage: "participant", participantId };
    const body = {
      token,
      persona: VALID_PERSONA,
      comprehensionChoice: CORRECT,
      outcomes: clientOutcomes(token),
    };
    const first = await postSubmit(body);
    expect(first.status).toBe(200);
    const second = await postSubmit(body);
    expect([404, 409]).toContain(second.status);
    const { taskStore } = await import("../lib/stores");
    expect(await taskStore().listEarnings(participantId)).toHaveLength(1);
  });

  it("the battery study launches via the shared buildLaunchUrl (absolute taskUrl)", async () => {
    const { buildLaunchUrl } = await import("@senu/core");
    const { taskStore } = await import("../lib/stores");
    const study = await taskStore().getStudyForStart(STUDY_ID);
    expect(study).toBeTruthy();
    const url = buildLaunchUrl(
      study!.taskUrl,
      "tok_x",
      "https://senulabs.ai/complete",
    );
    expect(url).toContain("/game/" + STUDY_ID);
    expect(url).toContain("participant_id=tok_x");
  });
});

describe("single-outcome Guess-the-Price submit path — UNAFFECTED by the battery branch", () => {
  beforeEach(() => {
    delete process.env.DATABASE_URL;
  });

  it("still records a clean GTP play through the single-outcome path", async () => {
    const { taskStore, recordGuessThePriceStart } = await import("../lib/stores");
    const participantId = `participant_${randomUUID()}`;
    const token = `tok_${randomUUID()}`;
    await taskStore().reserveAttempt({
      participantId,
      studyId: "study_guess_the_price",
      token,
      arm: null,
      expiresAt: new Date(Date.now() + 3_600_000),
      now: new Date(),
      targetCompletions: null,
    });
    await recordGuessThePriceStart(token, Date.now() - 120_000);
    session = { stage: "participant", participantId };
    const res = await postSubmit(
      {
        token,
        persona: {
          price_sensitivity: "high",
          category_familiarity: "familiar",
          bid_direction: "over",
        },
        bought: true,
        comprehensionChoice: "buy",
      },
      "study_guess_the_price",
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { ok: boolean; arm: string };
    expect(data.ok).toBe(true);
    // The GTP path emits a calm/urgent arm, NOT the battery constant.
    expect(["calm", "urgent"]).toContain(data.arm);
  });
});
