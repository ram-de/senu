import { requireOperatorApi } from "../../../../../lib/auth";
import { buildBonusOperatorDeps } from "../deps.js";
import { handleApproveBonus } from "../handler.js";

// Operator "Approve bonus" action (build #7). POST {completionId, note?}. Releases
// a held effort-bonus → settles via the payout state machine (its own ledger leg,
// idempotent, A6). Operator session-gated (build #5). Runs on Node (needs pg).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const auth = await requireOperatorApi();
  if (!auth.ok) return auth.response;

  const raw = await request.json().catch(() => ({}));
  const { status, body } = await handleApproveBonus(
    raw,
    auth.operator,
    buildBonusOperatorDeps(),
  );
  return Response.json(body, { status });
}
