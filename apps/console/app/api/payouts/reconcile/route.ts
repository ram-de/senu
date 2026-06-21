import { reconcilePayouts } from "@senu/core";
import { buildReconcileDeps } from "../deps.js";

// Payout reconciler (build #6 — the DURABLE backbone). POST only,
// internal/cron-triggered. Sweeps `created` payouts with no provider ref and
// processes them, then polls `processing` payouts and applies terminal states +
// ledger settlement. Idempotent + re-runnable. Runs on Node.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Optional shared-secret guard. When `SENU_RECONCILE_TOKEN` is set, the caller
 * must present it as `Authorization: Bearer <token>`; this keeps the money-moving
 * sweep from being triggered by an anonymous external caller. In dev (no token
 * set) it's open so the script/cron works without ceremony.
 */
function authorized(request: Request): boolean {
  const expected = process.env.SENU_RECONCILE_TOKEN;
  if (!expected) return true;
  const header = request.headers.get("authorization") ?? "";
  return header === `Bearer ${expected}`;
}

export async function POST(request: Request): Promise<Response> {
  if (!authorized(request)) {
    return Response.json({ ok: false, reason: "unauthorized" }, { status: 401 });
  }

  const result = await reconcilePayouts(buildReconcileDeps());
  return Response.json({ ok: true, ...result }, { status: 200 });
}
