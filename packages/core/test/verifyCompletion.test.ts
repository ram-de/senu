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
