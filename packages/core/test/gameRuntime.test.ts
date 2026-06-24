import { describe, expect, it } from "vitest";
import {
  assignArm,
  buildCompletionBody,
  buildDefaultGuessThePriceSpec,
  buildGuessThePricePayload,
  GUESS_THE_PRICE_COMPREHENSION,
  GUESS_THE_PRICE_PERSONA_ALLOW,
  GUESS_THE_PRICE_PERSONA_ITEMS,
  trialParamsForArm,
} from "../src/gameRuntime.js";
import { parseStudySpec } from "../src/studySpec.js";
import { GUESS_THE_PRICE_TEMPLATE_V1 } from "../src/templates.js";
import { GUESS_THE_PRICE_V1 } from "../src/exportEnvelope.js";
import { checksumPayload, signPayload, verifySignature } from "../src/crypto.js";

describe("gameRuntime — default fixture spec", () => {
  it("builds a template-valid Guess-the-Price StudySpec", () => {
    const spec = buildDefaultGuessThePriceSpec();
    // The fixture must pass the SAME validator (incl. template envelope) PR 5 will
    // run on DB specs — a fixture that can't parse can't drive the real runtime.
    expect(() => parseStudySpec(spec, GUESS_THE_PRICE_TEMPLATE_V1)).not.toThrow();
    expect(spec.arms.map((a) => a.name)).toEqual(["calm", "urgent"]);
    expect(spec.primaryOutcome).toBe("bought");
  });

  it("persona item ids + option values match the GUESS_THE_PRICE_V1 covariate allow-lists", () => {
    // The runtime must only offer values the export schema accepts, else the
    // covariate is silently dropped at export. Cross-check field by field.
    const allowByPath = new Map(
      GUESS_THE_PRICE_V1.fields
        .filter((f) => f.source.startsWith("persona."))
        .map((f) => [
          f.source.slice("persona.".length),
          "allow" in f ? f.allow : [],
        ]),
    );
    for (const item of GUESS_THE_PRICE_PERSONA_ITEMS) {
      const allow = allowByPath.get(item.id);
      expect(allow, `schema has covariate ${item.id}`).toBeTruthy();
      const offered = item.options.map((o) => o.value);
      expect(offered).toEqual(allow);
      expect(GUESS_THE_PRICE_PERSONA_ALLOW[item.id]).toEqual(offered);
    }
  });
});

describe("gameRuntime — server-side deterministic arm assignment", () => {
  const spec = buildDefaultGuessThePriceSpec();

  it("is deterministic given the seed (same seed → same arm)", () => {
    const a = assignArm(spec, "tok_abc123");
    const b = assignArm(spec, "tok_abc123");
    expect(a.name).toBe(b.name);
  });

  it("assigns one of the spec's arms, with their role binding intact", () => {
    const arm = assignArm(spec, "tok_xyz");
    expect(["calm", "urgent"]).toContain(arm.name);
    expect(arm.role).toBe(arm.name === "calm" ? "baseline" : "manipulation");
  });

  it("honours the allocation distribution over many seeds (~50/50)", () => {
    let urgent = 0;
    const N = 4000;
    for (let i = 0; i < N; i++) {
      if (assignArm(spec, `seed_${i}`).name === "urgent") urgent++;
    }
    const frac = urgent / N;
    // 50/50 design — well within a generous band for N=4000.
    expect(frac).toBeGreaterThan(0.45);
    expect(frac).toBeLessThan(0.55);
  });

  it("respects a skewed allocation (90/10 → mostly baseline)", () => {
    const skewed = parseStudySpec(
      {
        ...spec,
        randomization: { blockSize: 10, allocation: [0.9, 0.1] },
      },
      GUESS_THE_PRICE_TEMPLATE_V1,
    );
    let calm = 0;
    const N = 4000;
    for (let i = 0; i < N; i++) {
      if (assignArm(skewed, `s_${i}`).name === "calm") calm++;
    }
    expect(calm / N).toBeGreaterThan(0.85);
  });

  it("trialParamsForArm: urgent shows the anchor, calm does not", () => {
    const calm = spec.arms.find((a) => a.name === "calm")!;
    const urgent = spec.arms.find((a) => a.name === "urgent")!;
    expect(trialParamsForArm(calm).anchorShown).toBe(false);
    expect(trialParamsForArm(urgent).anchorShown).toBe(true);
    expect(trialParamsForArm(urgent).anchorLabel).toBeTruthy();
  });
});

describe("gameRuntime — completion payload + signing (verifies under verifySignature)", () => {
  it("buildGuessThePricePayload matches the export schema source paths", () => {
    const payload = buildGuessThePricePayload({
      arm: "urgent",
      persona: {
        price_sensitivity: "high",
        category_familiarity: "familiar",
        bid_direction: "over",
      },
      bought: true,
      reason: "felt like a deal",
    });
    expect(payload).toMatchObject({
      persona: {
        price_sensitivity: "high",
        category_familiarity: "familiar",
        bid_direction: "over",
      },
      bought: true,
      arm: "urgent",
      reason: "felt like a deal",
    });
  });

  it("builds a body whose signature VERIFIES and whose checksum matches the canonical payload", () => {
    const secret = "study-secret-xyz";
    const arm = assignArm(buildDefaultGuessThePriceSpec(), "tok_seed_1").name;
    const payload = buildGuessThePricePayload({
      arm,
      persona: {
        price_sensitivity: "medium",
        category_familiarity: "somewhat",
        bid_direction: "accurate",
      },
      bought: false,
    });
    const body = buildCompletionBody({
      attemptId: "attempt_1",
      token: "tok_seed_1",
      arm,
      payload,
      payloadChecksum: checksumPayload(payload),
      attention: true,
      durationS: 75,
      nonce: "nonce-1",
    });

    // The checksum the body carries must equal the canonical checksum verify recomputes.
    expect(body.payload_checksum).toBe(checksumPayload(body.payload));

    // The signature over the FULL canonical body must verify under verifySignature
    // (exactly the check `verifyCompletion` runs at the S2S authority).
    const signature = signPayload(secret, body);
    expect(verifySignature(secret, body, signature)).toBe(true);
    // A tampered body (flip bought via a different payload) must NOT verify.
    expect(verifySignature(secret, { ...body, attention: false }, signature)).toBe(
      false,
    );
  });

  it("the buy choice never changes the body shape that gets signed (payout firewall)", () => {
    // bought true vs false: the body differs only in payload.bought; the structure
    // (and therefore the payout path, which ignores `bought`) is identical.
    const base = {
      attemptId: "a",
      token: "t",
      arm: "calm",
      attention: true,
      durationS: 60,
      nonce: "n",
    };
    const bought = buildGuessThePricePayload({
      arm: "calm",
      persona: { price_sensitivity: "low" },
      bought: true,
    });
    const kept = buildGuessThePricePayload({
      arm: "calm",
      persona: { price_sensitivity: "low" },
      bought: false,
    });
    const b1 = buildCompletionBody({
      ...base,
      payload: bought,
      payloadChecksum: checksumPayload(bought),
    });
    const b2 = buildCompletionBody({
      ...base,
      payload: kept,
      payloadChecksum: checksumPayload(kept),
    });
    expect(Object.keys(b1).sort()).toEqual(Object.keys(b2).sort());
    expect((b1.payload as { bought: boolean }).bought).toBe(true);
    expect((b2.payload as { bought: boolean }).bought).toBe(false);
  });

  it("comprehension item has exactly one correct option present in its options", () => {
    const c = GUESS_THE_PRICE_COMPREHENSION;
    expect(c.options.map((o) => o.value)).toContain(c.correctValue);
  });
});
