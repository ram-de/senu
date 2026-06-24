import { startTask } from "@senu/core";
import { getSession } from "../../../../../lib/session";
import { qualityStore, taskStore } from "../../../../../lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/tasks/[studyId]/start
 *
 * Issue (or resume) a one-time attempt token for a study (ARCHITECTURE.md A1,
 * DESIGN §8.1). Requires a `participant`-stage session — only an onboarded
 * participant can start a task. Refuses a study the participant has already
 * completed; reuses a live unexpired attempt instead of double-issuing.
 *
 * The arm is NULL at start: Split the Loot is a Mode-A experiment (§7.3) — the
 * task self-randomizes and declares its arm at completion, so Senu does not
 * assign one here.
 *
 * Returns `{ taskUrl, token, expiresAt, launchUrl }` where `launchUrl` is the
 * task URL with `?participant_id=TOKEN` and a `senulabs.ai/complete?token=…`
 * redirect appended (the runner loads `launchUrl`).
 */
export async function POST(
  _request: Request,
  ctx: { params: Promise<{ studyId: string }> },
): Promise<Response> {
  const session = await getSession();
  if (!session || session.stage !== "participant" || !session.participantId) {
    return Response.json(
      { ok: false, reason: "no_participant_session" },
      { status: 401 },
    );
  }

  const { studyId } = await ctx.params;

  // Pass the quality store so `startTask` enforces the study's quality-as-eligibility
  // gate as a fail-CLOSED WRITE gate (epic #115) — a participant who doesn't meet a
  // gated study's minimums can't mint an attempt even by POSTing the studyId directly
  // (the task-list filter only HIDES the card; this refuses issuance). A study with
  // no targeting spec gates no one, so the common path is unchanged.
  const result = await startTask(
    { participantId: session.participantId, studyId },
    taskStore(),
    qualityStore(),
  );

  if (!result.ok) {
    const status =
      result.reason === "study_not_found"
        ? 404
        : result.reason === "not_eligible"
          ? 403
          : 409;
    return Response.json({ ok: false, reason: result.reason }, { status });
  }

  return Response.json({
    ok: true,
    token: result.token,
    taskUrl: result.taskUrl,
    launchUrl: result.launchUrl,
    expiresAt: result.expiresAt.toISOString(),
    reused: result.reused,
  });
}
