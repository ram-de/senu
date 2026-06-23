import { z } from "zod";
import { requireOperatorApi } from "../../../../../../lib/auth";
import { operatorRepo } from "../../../../../../lib/stores";

// Operator "study lock" toggle (reversible). POST {locked: boolean}. Locking a
// study closes it to NEW participants — it's hidden from the task feed and
// startTask refuses to issue an attempt (study_locked). Unlocking re-opens it.
// Touches ONLY studies.locked_at — existing completions/payouts are untouched.
// Operator session-gated (build #5). Runs on Node (needs pg).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ locked: z.boolean() });

export async function POST(
  request: Request,
  ctx: { params: Promise<{ studyId: string }> },
): Promise<Response> {
  const auth = await requireOperatorApi();
  if (!auth.ok) return auth.response;

  const raw = await request.json().catch(() => ({}));
  const parsed = Body.safeParse(raw);
  if (!parsed.success) {
    return Response.json({ ok: false, reason: "invalid" }, { status: 400 });
  }

  const { studyId } = await ctx.params;
  // Validate the path param as a UUID before it reaches the repo (mirrors the
  // bonus route's id check) — a malformed id is a 400, not a DB uuid-cast 500.
  if (!z.string().uuid().safeParse(studyId).success) {
    return Response.json({ ok: false, reason: "invalid" }, { status: 400 });
  }

  const result = await operatorRepo().setStudyLocked(
    studyId,
    parsed.data.locked,
  );
  if (!result) {
    return Response.json({ ok: false, reason: "not_found" }, { status: 404 });
  }

  return Response.json({ ok: true, locked: Boolean(result.lockedAt) });
}
