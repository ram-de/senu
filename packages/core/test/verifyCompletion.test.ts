import { describe, expect, it } from "vitest";
import {
  checksumPayload,
  shouldAutoReleaseBonus,
  verifyCompletion,
  type NormalizedCompletion,
} from "../src/index.js";
import { createFakeVerifyDeps } from "./fakes.js";
import { SECRET, makeAttempt, makeBody, makeStudy, signed } from "./builders.js";

function world(opts: Parameters<typeof createFakeVerifyDeps>[0]) {
  return createFakeVerifyDeps(opts);
}

describe("verifyCompletion", () => {
  it("accepts a valid HMAC completion and normalizes it", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({
      study,
      attempt,
      participantHashes: { phoneHash: "ph", vpaHash: "vp" },
    });
    const body = makeBody({ token: attempt.token });

    const res = await verifyCompletion(signed(body), deps);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.normalized.attemptId).toBe(attempt.id);
      expect(res.normalized.participantId).toBe(attempt.participantId);
      expect(res.normalized.token).toBe(attempt.token);
      expect(res.normalized.durationS).toBe(45);
      expect(res.normalized.arm).toBeNull();
    }
  });

  it("rejects a bad signature", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({ study, attempt });
    const body = makeBody({ token: attempt.token });
    const { rawBody } = signed(body);

    const res = await verifyCompletion(
      { rawBody, signature: "deadbeef" },
      deps,
    );
    expect(res).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects a tampered body whose signature no longer matches", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({ study, attempt });
    const body = makeBody({ token: attempt.token });
    const { signature } = signed(body);
    // Tamper after signing.
    const tampered = JSON.stringify({ ...body, duration_s: 9999 });
    const res = await verifyCompletion({ rawBody: tampered, signature }, deps);
    expect(res).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects an unknown token", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({ study, attempt });
    const body = makeBody({ token: "nope" });
    const res = await verifyCompletion(signed(body), deps);
    expect(res).toEqual({ ok: false, reason: "unknown_token" });
  });

  it("rejects a replayed/used token (attempt already completed)", async () => {
    const study = makeStudy();
    const attempt = makeAttempt({ status: "completed" });
    const deps = world({ study, attempt });
    const body = makeBody({ token: attempt.token });
    const res = await verifyCompletion(signed(body), deps);
    expect(res).toEqual({ ok: false, reason: "token_used" });
  });

  it("rejects an expired token", async () => {
    const study = makeStudy();
    const attempt = makeAttempt({ expiresAt: new Date(Date.now() - 1000) });
    const deps = world({ study, attempt });
    const body = makeBody({ token: attempt.token });
    const res = await verifyCompletion(signed(body), deps);
    expect(res).toEqual({ ok: false, reason: "token_expired" });
  });

  it("rejects too-fast and asks for a too_fast fraud flag", async () => {
    const study = makeStudy({ minTimeS: 30 });
    const attempt = makeAttempt();
    const deps = world({ study, attempt });
    const body = makeBody({ token: attempt.token, durationS: 5 });
    const res = await verifyCompletion(signed(body), deps);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe("too_fast");
      expect(res.flag).toEqual({ attemptId: attempt.id, kind: "too_fast" });
    }
  });

  it("rejects a failed attention check", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({ study, attempt });
    const body = makeBody({ token: attempt.token, attention: false });
    const res = await verifyCompletion(signed(body), deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("attention_fail");
  });

  it("rejects a one-per-task duplicate (existing completion for attempt)", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({
      study,
      attempt,
      completedAttemptIds: new Set([attempt.id]),
    });
    const body = makeBody({ token: attempt.token });
    const res = await verifyCompletion(signed(body), deps);
    expect(res).toEqual({ ok: false, reason: "duplicate_completion" });
  });

  it("rejects a duplicate for the same participant+study", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({
      study,
      attempt,
      completedParticipantStudy: new Set([
        `${attempt.participantId}:${attempt.studyId}`,
      ]),
    });
    const body = makeBody({ token: attempt.token });
    const res = await verifyCompletion(signed(body), deps);
    expect(res).toEqual({ ok: false, reason: "duplicate_completion" });
  });

  it("rejects a device duplicate", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({
      study,
      attempt,
      participantHashes: { phoneHash: "ph", vpaHash: "vp" },
      seenDevices: new Set(["dev-1"]),
    });
    const body = makeBody({ token: attempt.token, deviceFingerprint: "dev-1" });
    const res = await verifyCompletion(signed(body), deps);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe("device_dup");
      expect(res.flag?.kind).toBe("device_dup");
    }
  });

  it("rejects a phone duplicate", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({
      study,
      attempt,
      participantHashes: { phoneHash: "ph", vpaHash: "vp" },
      seenPhones: new Set(["ph"]),
    });
    const body = makeBody({ token: attempt.token });
    const res = await verifyCompletion(signed(body), deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("phone_dup");
  });

  it("rejects a VPA duplicate", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({
      study,
      attempt,
      participantHashes: { phoneHash: "ph", vpaHash: "vp" },
      seenVpas: new Set(["vp"]),
    });
    const body = makeBody({ token: attempt.token });
    const res = await verifyCompletion(signed(body), deps);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("vpa_dup");
  });

  it("rejects a checksum mismatch", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({ study, attempt });
    const payload = { choice: "steal" };
    const body = makeBody({
      token: attempt.token,
      payload,
      payloadChecksum: "wrong-checksum",
    });
    // Re-sign so the signature is valid but the checksum is internally wrong.
    const res = await verifyCompletion(signed(body), deps);
    expect(res).toEqual({ ok: false, reason: "checksum_mismatch" });
  });

  it("rejects a missing payload", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({ study, attempt });
    // Build a body then null out payload + recompute a matching checksum so we
    // isolate the missing-payload guard.
    const body = makeBody({ token: attempt.token });
    body.payload = null;
    body.payload_checksum = checksumPayload(null);
    const res = await verifyCompletion(signed(body), deps);
    expect(res).toEqual({ ok: false, reason: "missing_payload" });
  });

  it("rejects a malformed (non-JSON) body", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({ study, attempt });
    const res = await verifyCompletion(
      { rawBody: "{not json", signature: "x" },
      deps,
    );
    expect(res).toEqual({ ok: false, reason: "malformed_body" });
  });

  it("validates the arm against the declared set for experiments", async () => {
    const study = makeStudy({
      mode: "experiment",
      armField: "arm",
      armValues: ["A", "B"],
    });
    const attempt = makeAttempt();
    const deps = world({
      study,
      attempt,
      participantHashes: { phoneHash: "ph", vpaHash: null },
    });

    // Valid arm passes.
    const okBody = makeBody({ token: attempt.token, arm: "A" });
    const okRes = await verifyCompletion(signed(okBody), deps);
    expect(okRes.ok).toBe(true);
    if (okRes.ok) expect(okRes.normalized.arm).toBe("A");

    // Out-of-set arm is rejected.
    const badBody = makeBody({ token: attempt.token, arm: "Z" });
    const badRes = await verifyCompletion(signed(badBody), deps);
    expect(badRes).toEqual({ ok: false, reason: "arm_invalid" });
  });
});

// Build #7: the bonus auto-release predicate. A completion reaching this point has
// already cleared every HARD gate (attention, duration floor, dedup), so a clean
// completion normalizes with `borderline: false` and auto-releases the bonus.
describe("shouldAutoReleaseBonus (build #7)", () => {
  it("a clean verified completion normalizes borderline:false → auto-release", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = createFakeVerifyDeps({ study, attempt });
    const res = await verifyCompletion(signed(makeBody({ token: attempt.token })), deps);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.normalized.borderline).toBe(false);
      expect(shouldAutoReleaseBonus(res.normalized)).toBe(true);
    }
  });

  it("a borderline completion withholds the bonus (the operator-review path)", () => {
    const n: NormalizedCompletion = {
      attemptId: "a",
      participantId: "p",
      studyId: "s",
      token: "t",
      arm: null,
      durationS: 60,
      attentionPass: true,
      payloadChecksum: "x",
      rawPayload: {},
      deviceFingerprint: null,
      borderline: true,
    };
    expect(shouldAutoReleaseBonus(n)).toBe(false);
  });
});

// #45: the response-time z-score now drives `borderline` on the SUCCESS path,
// AFTER every hard gate. A `slowMean` distribution lets a normal (45s) body sit
// near the mean; pushing the body far below it crosses the −3σ fast threshold.
describe("verifyCompletion borderline z-score (#45)", () => {
  // A stable distribution (count ≥ 30) centered at 60s, sd 5s. minTimeS stays 30,
  // so a 40s body is above the floor but z = (40−60)/5 = −4 < −3 ⇒ borderline.
  const stableSlow = { count: 60, mean: 60, stddev: 5 };

  it("warm-up: count < warmupMin ⇒ borderline:false (no early flagging)", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({
      study,
      attempt,
      // Even though 40s is way below this mean, the distribution is pre-warmup.
      responseTimeStats: { count: 5, mean: 60, stddev: 5 },
    });
    const body = makeBody({ token: attempt.token, durationS: 40 });
    const res = await verifyCompletion(signed(body), deps);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.normalized.borderline).toBe(false);
      expect(shouldAutoReleaseBonus(res.normalized)).toBe(true);
    }
  });

  it("a clean, normal-duration completion ⇒ borderline:false ⇒ auto-release", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({
      study,
      attempt,
      // 45s body vs mean 45, sd 5 ⇒ z = 0 ⇒ not fast.
      responseTimeStats: { count: 60, mean: 45, stddev: 5 },
    });
    const body = makeBody({ token: attempt.token, durationS: 45 });
    const res = await verifyCompletion(signed(body), deps);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.normalized.borderline).toBe(false);
      expect(shouldAutoReleaseBonus(res.normalized)).toBe(true);
    }
  });

  it("above-floor but suspiciously FAST ⇒ borderline:true ⇒ bonus withheld, base still pays", async () => {
    const study = makeStudy({ minTimeS: 30 });
    const attempt = makeAttempt();
    const deps = world({ study, attempt, responseTimeStats: stableSlow });
    // 40s is ABOVE the 30s floor (NOT too_fast) yet z = (40−60)/5 = −4 < −3.
    const body = makeBody({ token: attempt.token, durationS: 40 });
    const res = await verifyCompletion(signed(body), deps);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.normalized.borderline).toBe(true);
      // Bonus is withheld...
      expect(shouldAutoReleaseBonus(res.normalized)).toBe(false);
      // ...but the completion itself succeeded (base still pays — no rejection).
      expect(res.normalized.durationS).toBe(40);
      expect(res.normalized.attentionPass).toBe(true);
    }
  });

  it("an unusually SLOW completion ⇒ borderline:false (slow is not withheld)", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({
      study,
      attempt,
      // mean 20, sd 2 ⇒ a 45s body has z = +12.5 (very slow) ⇒ NOT borderline.
      responseTimeStats: { count: 60, mean: 20, stddev: 2 },
    });
    const body = makeBody({ token: attempt.token, durationS: 45 });
    const res = await verifyCompletion(signed(body), deps);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.normalized.borderline).toBe(false);
  });

  it("stddev = 0 guard ⇒ borderline:false", async () => {
    const study = makeStudy();
    const attempt = makeAttempt();
    const deps = world({
      study,
      attempt,
      responseTimeStats: { count: 60, mean: 60, stddev: 0 },
    });
    const body = makeBody({ token: attempt.token, durationS: 40 });
    const res = await verifyCompletion(signed(body), deps);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.normalized.borderline).toBe(false);
  });

  it("REGRESSION: a too_fast (below minTimeS) completion rejects FIRST — never reaches the z-score", async () => {
    const study = makeStudy({ minTimeS: 30 });
    const attempt = makeAttempt();
    // A distribution that WOULD flag borderline if reached — but the hard floor
    // must reject first, so the z-score is never computed.
    const deps = world({ study, attempt, responseTimeStats: stableSlow });
    const body = makeBody({ token: attempt.token, durationS: 5 });
    const res = await verifyCompletion(signed(body), deps);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe("too_fast");
      expect(res.flag).toEqual({ attemptId: attempt.id, kind: "too_fast" });
    }
  });

  it("derives the same flag from raw durations via the fake's stddev_samp", async () => {
    const study = makeStudy({ minTimeS: 30 });
    const attempt = makeAttempt();
    // 30 completions all at 60s except a little spread → tight mean≈60. A 40s
    // body is far below. Use a spread that yields sd small enough for z < −3.
    const durations = Array.from({ length: 30 }, (_, i) => 60 + (i % 2 === 0 ? 1 : -1));
    const deps = world({ study, attempt, studyDurations: durations });
    const body = makeBody({ token: attempt.token, durationS: 40 });
    const res = await verifyCompletion(signed(body), deps);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.normalized.borderline).toBe(true);
  });
});
