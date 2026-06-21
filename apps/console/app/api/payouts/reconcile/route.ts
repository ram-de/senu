import { reconcilePayouts } from "@senu/core";
import { buildReconcileDeps } from "../deps.js";

// Payout reconciler (build #6 — the DURABLE backbone). POST only,
// internal/cron-triggered. Sweeps `created` payouts with no provider ref and
// processes them, then polls `processing` payouts and applies terminal states +
// ledger settlement. Idempotent + re-runnable. Runs on Node.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const isProd = (): boolean => process.env.NODE_ENV === "production";

/**
 * Shared-secret guard. The caller must present `SENU_RECONCILE_TOKEN` as
 * `Authorization: Bearer <token>` to trigger the money-moving sweep. In dev (no
 * token set) it's open so the script/cron works without ceremony — but in
 * PRODUCTION the token is REQUIRED and a missing/blank token fails CLOSED (codex
 * P1): an unauthenticated POST must never be able to drive payouts in prod.
 */
function authorized(request: Request): { ok: true } | { ok: false; reason: string } {
  const expected = process.env.SENU_RECONCILE_TOKEN;
  if (!expected) {
    if (isProd()) return { ok: false, reason: "reconcile_token_unset" };
    return { ok: true };
  }
  const header = request.headers.get("authorization") ?? "";
  return header === `Bearer ${expected}`
    ? { ok: true }
    : { ok: false, reason: "unauthorized" };
}

export async function POST(request: Request): Promise<Response> {
  const auth = authorized(request);
  if (!auth.ok) {
    return Response.json({ ok: false, reason: auth.reason }, { status: 401 });
  }

  const result = await reconcilePayouts(buildReconcileDeps());
  return Response.json({ ok: true, ...result }, { status: 200 });
}
