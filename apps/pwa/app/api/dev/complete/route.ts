import { randomUUID } from "node:crypto";
import {
  checksumPayload,
  recordCompletionQualitySignals,
  shouldAutoReleaseBonus,
  signPayload,
  verifyCompletion,
} from "@senu/core";
import { getSession } from "../../../../lib/session";
import {
  DuplicateSimulatedCompletionError,
  devCompleteWithDb,
  devFindLiveAttempt,
  devQualityDeps,
  devRecordSimulatedCompletion,
  devVerifyDeps,
  splitTheLootHmacSecret,
} from "../../../../lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * DEV-ONLY completion simulator (NOT a production route).
 *
 * Locally the external task host (decisionlab.click) can't POST the signed S2S
 * completion to a laptop, so a participant can play but never reach "earned".
 * This route stands in for that task-host backend: it builds + HMAC-SIGNS a clean
 * completion for the caller's OWN live attempt and records it through the REAL
 * `verifyCompletion` path (genuine signature + every hard gate), then an honest
 * "on its way" (created) completion — exactly the loop the real authority runs.
 *
 * Two storage backends, ONE behaviour:
 *   • DATABASE_URL set  → record against the real DB via the same verify→apply→
 *     quality authority the console `/api/complete` uses (`devCompleteWithDb`), so
 *     console-created studies are completable locally and earnings/ledger/quality
 *     all populate. The completion is signed with the study's resolved HMAC secret
 *     (a dev fallback covers refs whose env var is unset).
 *   • no DATABASE_URL   → the in-memory demo path below.
 *
 * Gated to non-production ONLY: 404 when NODE_ENV === "production" (the check is
 * inlined at build, so the route is gone from the prod bundle). It also requires
 * the participant session and only ever completes THAT participant's own attempt,
 * so it can never fabricate a completion for someone else. The production money
 * authority (console `/api/complete`) is untouched.
 */
function disabled(): boolean {
  return process.env.NODE_ENV === "production";
}

export async function POST(request: Request): Promise<Response> {
  if (disabled()) {
    return new Response("Not found", { status: 404 });
  }

  const session = await getSession();
  if (!session || session.stage !== "participant" || !session.participantId) {
    return Response.json(
      { ok: false, reason: "no_participant_session" },
      { status: 401 },
    );
  }

  let token: unknown;
  try {
    token = ((await request.json()) as { token?: unknown })?.token;
  } catch {
    return Response.json({ ok: false, reason: "bad_request" }, { status: 400 });
  }
  if (typeof token !== "string" || !token) {
    return Response.json({ ok: false, reason: "missing_token" }, { status: 400 });
  }

  // DB-backed local stack: record through the real authority over Postgres so the
  // loop closes for any console-created study (not just the in-memory demo seed).
  if (process.env.DATABASE_URL) {
    const result = await devCompleteWithDb(token, session.participantId);
    return Response.json(result.body, { status: result.status });
  }

  const attempt = devFindLiveAttempt(token, session.participantId);
  if (!attempt) {
    return Response.json(
      { ok: false, reason: "no_live_attempt" },
      { status: 404 },
    );
  }

  // The completion body the task-host backend would POST. A clean, quality-ok
  // play: attention pass + a duration comfortably over any Phase-1 floor. The
  // Mode-A arm is declared here (the task self-randomizes — §7.3).
  const payload = { simulated: true } as const;
  const body = {
    attempt_id: attempt.id,
    token: attempt.token,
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
  if (!verified.ok) {
    // Should not happen on the happy path; surface the reason for debugging.
    return Response.json(
      { ok: false, reason: verified.reason },
      { status: 422 },
    );
  }

  let result;
  try {
    result = devRecordSimulatedCompletion(verified.normalized, {
      bonusReleased: shouldAutoReleaseBonus(verified.normalized),
    });
  } catch (e) {
    // Concurrent dev POST already recorded this attempt — preserve one-per-task.
    if (e instanceof DuplicateSimulatedCompletionError) {
      return Response.json(
        { ok: false, reason: "duplicate_completion" },
        { status: 409 },
      );
    }
    throw e;
  }

  // BEST-EFFORT, POST-RECORD respondent-quality emission (#46), mirroring the real
  // S2S authority. Wrapped in try/catch so a quality error never fails the dev
  // completion response. A replay is a no-op (`appendObservationIfNew`).
  try {
    await recordCompletionQualitySignals(
      {
        participantId: verified.normalized.participantId,
        studyId: verified.normalized.studyId,
        attemptId: verified.normalized.attemptId,
        completionId: result.completionId,
        durationS: verified.normalized.durationS,
      },
      { ...devQualityDeps(), now: () => new Date() },
    );
  } catch (err) {
    console.error("[dev/complete] quality emission failed (ignored):", err);
  }

  return Response.json({
    ok: true,
    amountPaise: Number(result.amountPaise),
    bonusPaise: Number(result.bonusPaise),
    bonusReleased: result.bonusReleased,
    simulated: true,
  });
}
