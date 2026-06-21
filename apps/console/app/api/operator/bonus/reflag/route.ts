import { requireOperatorApi } from "../../../../../lib/auth";
import { buildBonusOperatorDeps } from "../deps.js";
import { handleReflag } from "../handler.js";

// Operator "Re-flag" action (build #7). POST {completionId, note?}. Pushes a clean
// completion back to the review queue: HOLDS the (unpaid) bonus + records a review.
// Never claws back already-`paid` base money (Phase-1 boundary). Operator session-
// gated (build #5). Runs on Node (needs pg).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const auth = await requireOperatorApi();
  if (!auth.ok) return auth.response;

  const raw = await request.json().catch(() => ({}));
  const { status, body } = await handleReflag(
    raw,
    auth.operator,
    buildBonusOperatorDeps(),
  );
  return Response.json(body, { status });
}
