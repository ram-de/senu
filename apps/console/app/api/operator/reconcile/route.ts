import { reconcilePayouts } from "@senu/core";
import { requireOperatorApi } from "../../../../lib/auth";
import { buildReconcileDeps } from "../../payouts/deps.js";

// Operator "Run reconcile" action (build #5). The payouts monitor's button POSTs
// here. Operator-gated by the session (a browser operator), then runs the SAME
// durable reconcile sweep as the cron route (/api/payouts/reconcile). The cron
// route keeps its own bearer-token guard for machine callers; this route is the
// in-console, session-authenticated path. Runs on Node (needs pg).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(): Promise<Response> {
  const auth = await requireOperatorApi();
  if (!auth.ok) return auth.response;

  const result = await reconcilePayouts(buildReconcileDeps());
  return Response.json({ ok: true, ...result }, { status: 200 });
}
