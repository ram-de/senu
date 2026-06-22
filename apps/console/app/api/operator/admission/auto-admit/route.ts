import { requireOperatorApi } from "../../../../../lib/auth";
import { buildAdminAdmissionDeps } from "../deps.js";
import { handleSetAutoAdmit } from "../handler.js";

// Operator "Auto-admit" toggle (issue #42). POST {enabled}. Flips the auto-admit
// setting; turning it ON ALSO drains the existing waitlist (promote all waitlisted
// → admitted, FIFO) atomically — the founder's "let users in" switch. Operator
// session-gated (build #5). Runs on Node (needs pg).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const auth = await requireOperatorApi();
  if (!auth.ok) return auth.response;

  const raw = await request.json().catch(() => ({}));
  const { status, body } = await handleSetAutoAdmit(
    raw,
    buildAdminAdmissionDeps(),
  );
  return Response.json(body, { status });
}
