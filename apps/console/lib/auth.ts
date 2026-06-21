import "server-only";
import { redirect } from "next/navigation";
import { getOperatorSession } from "./operatorSession";

/**
 * The operator auth gate (build #5). All operator console PAGES and the
 * operator-only admin APIs sit behind a real operator session; the
 * participant-facing S2S routes do NOT (they carry their own HMAC).
 *
 * The pure path policy (`isOperatorGated`, `S2S_ROUTES`) lives in
 * `authPolicy.ts` (no server-only) so the edge middleware and unit tests can
 * import it; this module adds the page/API guards.
 *
 * The reconcile route (/api/payouts/reconcile) keeps its OWN bearer-token guard
 * (build #6) for cron callers; the console additionally requires an operator
 * session when its "Run reconcile" button calls it (/api/operator/reconcile).
 * So it is operator-gated for browser callers AND token-guarded for machine
 * callers — defense in depth.
 */

export { S2S_ROUTES, isOperatorGated } from "./authPolicy";

/**
 * Page-level guard: redirect to /login when there is no operator session.
 * Call at the top of every operator page's server component.
 */
export async function requireOperator(): Promise<{ operator: string }> {
  const session = await getOperatorSession();
  if (!session) redirect("/login");
  return session;
}

/**
 * API-level guard: returns the session or a 401 Response. Call at the top of
 * every operator-only API route handler.
 */
export async function requireOperatorApi(): Promise<
  { ok: true; operator: string } | { ok: false; response: Response }
> {
  const session = await getOperatorSession();
  if (!session) {
    return {
      ok: false,
      response: Response.json(
        { ok: false, reason: "no_operator_session" },
        { status: 401 },
      ),
    };
  }
  return { ok: true, operator: session.operator };
}
