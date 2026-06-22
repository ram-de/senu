import { requireOperatorApi } from "../../../../../lib/auth";
import { buildAdminAdmissionDeps } from "../deps.js";
import { handleSetCap } from "../handler.js";

// Operator "Set cap" action (issue #42). POST {cap}. Changes the live admission
// cap (no redeploy — the gate reads it live). Operator session-gated (build #5).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const auth = await requireOperatorApi();
  if (!auth.ok) return auth.response;

  const raw = await request.json().catch(() => ({}));
  const { status, body } = await handleSetCap(raw, buildAdminAdmissionDeps());
  return Response.json(body, { status });
}
