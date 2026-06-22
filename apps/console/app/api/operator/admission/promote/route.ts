import { requireOperatorApi } from "../../../../../lib/auth";
import { buildAdminAdmissionDeps } from "../deps.js";
import { handlePromote } from "../handler.js";

// Operator "Admit" action (issue #42). POST {participantId}. Promotes ONE
// waitlisted participant → admitted (manual concierge). Operator session-gated
// (build #5). Runs on Node (needs pg). ONBOARDING ADMISSION ONLY — never payment.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const auth = await requireOperatorApi();
  if (!auth.ok) return auth.response;

  const raw = await request.json().catch(() => ({}));
  const { status, body } = await handlePromote(raw, buildAdminAdmissionDeps());
  return Response.json(body, { status });
}
