import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  checksumPayload,
  shouldAutoReleaseBonus,
  signPayload,
  verifyCompletion,
} from "@senu/core";
import {
  devFindLiveAttempt,
  devRecordSimulatedCompletion,
  devVerifyDeps,
  splitTheLootHmacSecret,
  taskStore,
} from "../lib/stores";

/**
 * The dev-only completion simulator (apps/pwa/app/api/dev/complete) lets the local
 * participant loop reach "earned" without a task-host backend (the external task
 * can't POST a completion to a laptop). It must:
 *   1. run the REAL verifyCompletion (genuine HMAC signature + hard gates), and
 *   2. be UNREACHABLE in production (the only hard gate — the prod money authority
 *      is the console `/api/complete`). With a DB it records through the real
 *      DB authority (`devCompleteWithDb`); the in-memory helpers stay no-DB only.
 */

const STUDY_ID = "study_split_the_loot";

afterEach(() => {
  // Never leak a DB url into the next test (the in-memory path keys on its absence).
  delete process.env.DATABASE_URL;
});

async function seedLiveAttempt(): Promise<{ participantId: string; token: string }> {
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
  return { participantId, token };
}

describe("dev completion simulator — faithful in-memory completion", () => {
  it("real verifyCompletion accepts the simulator's signed body → records base + bonus", async () => {
    const { participantId, token } = await seedLiveAttempt();

    const attempt = devFindLiveAttempt(token, participantId);
    expect(attempt).not.toBeNull();

    // Build + SIGN exactly as the route does (the task-host backend stand-in).
    const payload = { simulated: true };
    const body = {
      attempt_id: attempt!.id,
      token,
      arm: "A",
      attention: true,
      duration_s: 120,
      payload_checksum: checksumPayload(payload),
      payload,
      nonce: randomUUID(),
    };
    const signature = signPayload(splitTheLootHmacSecret(), body);

    const verified = await verifyCompletion(
      { rawBody: JSON.stringify(body), signature },
      devVerifyDeps(),
    );
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;

    const out = devRecordSimulatedCompletion(verified.normalized, {
      bonusReleased: shouldAutoReleaseBonus(verified.normalized),
    });
    // Demo study economics: ₹50 base + ₹20 bonus, bonus auto-released.
    expect(out.amountPaise).toBe(5000n);
    expect(out.bonusPaise).toBe(2000n);
    expect(out.bonusReleased).toBe(true);

    // Status now resolves completed — but NEVER payout-green (created, no settle).
    const status = await taskStore().getAttemptStatus(token, participantId);
    expect(status?.completed).toBe(true);
    expect(status?.payoutState).toBe("created");
    expect(status?.amountPaise).toBe(5000n);

    // Earnings shows the base headline + the honest, on-its-way bonus leg.
    const earnings = await taskStore().listEarnings(participantId);
    expect(earnings).toHaveLength(1);
    expect(earnings[0]!.amountPaise).toBe(5000n);
    expect(earnings[0]!.payoutState).toBe("created");
    expect(earnings[0]!.bonus).toEqual({
      amountPaise: 2000n,
      payoutState: "created",
      utr: null,
    });
  });

  it("a second record for the same attempt is rejected (one-per-task invariant)", async () => {
    const { participantId, token } = await seedLiveAttempt();
    const attempt = devFindLiveAttempt(token, participantId)!;
    const payload = { simulated: true };
    const body = {
      attempt_id: attempt.id,
      token,
      arm: "A",
      attention: true,
      duration_s: 120,
      payload_checksum: checksumPayload(payload),
      payload,
      nonce: randomUUID(),
    };
    const verified = await verifyCompletion(
      { rawBody: JSON.stringify(body), signature: signPayload(splitTheLootHmacSecret(), body) },
      devVerifyDeps(),
    );
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;

    // First record succeeds; a concurrent/duplicate second must throw.
    devRecordSimulatedCompletion(verified.normalized, { bonusReleased: true });
    expect(() =>
      devRecordSimulatedCompletion(verified.normalized, { bonusReleased: true }),
    ).toThrow(/duplicate_completion/);

    // Exactly one completion landed.
    const earnings = await taskStore().listEarnings(participantId);
    expect(earnings).toHaveLength(1);
  });

  it("a forged signature is rejected by the real verifier (no completion written)", async () => {
    const { participantId, token } = await seedLiveAttempt();
    const payload = { simulated: true };
    const body = {
      attempt_id: "x",
      token,
      arm: "A",
      attention: true,
      duration_s: 120,
      payload_checksum: checksumPayload(payload),
      payload,
      nonce: randomUUID(),
    };
    const verified = await verifyCompletion(
      { rawBody: JSON.stringify(body), signature: "deadbeef" },
      devVerifyDeps(),
    );
    expect(verified.ok).toBe(false);
    if (verified.ok) return;
    expect(verified.reason).toBe("bad_signature");
    const earnings = await taskStore().listEarnings(participantId);
    expect(earnings).toHaveLength(0);
  });

  it("the dev route 404s in production — the only hard gate (no DB clause)", async () => {
    // The DATABASE_URL clause was removed: with a DB the route records through the
    // real DB authority (devCompleteWithDb), so a DB no longer disables it. The
    // sole kill switch is NODE_ENV === "production" (checked BEFORE session/DB, so
    // no request scope is needed). The prod money authority stays the console route.
    const env = process.env as Record<string, string | undefined>;
    const prevNodeEnv = env.NODE_ENV;
    env.NODE_ENV = "production";
    try {
      const { POST } = await import("../app/api/dev/complete/route");
      const res = await POST(
        new Request("http://localhost/api/dev/complete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: "anything" }),
        }),
      );
      expect(res.status).toBe(404);
    } finally {
      env.NODE_ENV = prevNodeEnv;
    }
  });

  it("the in-memory dev helpers refuse to run with a DB attached", async () => {
    process.env.DATABASE_URL = "postgres://localhost:5432/senu";
    expect(() => devVerifyDeps()).toThrow(/in-memory only/);
    expect(() => devFindLiveAttempt("t", "p")).toThrow(/in-memory only/);
  });

  it("reserveAttempt on a non-existent study returns study_not_found, not a dead attempt (#73)", async () => {
    const res = await taskStore().reserveAttempt({
      participantId: `participant_${randomUUID()}`,
      studyId: `study_${randomUUID()}`, // never seeded → vanished/never-existed
      token: `tok_${randomUUID()}`,
      arm: null,
      expiresAt: new Date(Date.now() + 3_600_000),
      now: new Date(),
      targetCompletions: null,
    });
    // Typed miss — NOT an ok:true attempt carrying an empty taskUrl (the old bug).
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe("study_not_found");
  });
});
