/**
 * Pure operator-gate path policy (build #5). NO `server-only` / Next imports, so
 * it is safe to import from the edge middleware AND from unit tests. The page /
 * API guards (`requireOperator`, `requireOperatorApi`) live in `auth.ts`.
 *
 * The two ungated S2S routes carry their OWN HMAC and must stay reachable
 * without an operator session:
 *   - POST /api/complete           (X-Senu-Signature HMAC, ARCHITECTURE.md A1)
 *   - POST /api/payouts/webhook    (X-Razorpay-Signature HMAC, build #4)
 */

/** Public S2S routes that must stay reachable WITHOUT an operator session. */
export const S2S_ROUTES: readonly string[] = [
  "/api/complete",
  "/api/payouts/webhook",
];

/**
 * Machine routes that authenticate THEMSELVES (not via the operator session) and
 * must therefore bypass the operator gate. The cron reconcile backbone (build #6)
 * is guarded by its own `SENU_RECONCILE_TOKEN` bearer (fail-closed in prod); if we
 * also operator-gated it, a token-bearing cron with no operator cookie would be
 * 401'd by the middleware before its own guard ran. The console's *button* uses
 * the session-gated `/api/operator/reconcile` instead.
 */
export const SELF_AUTHENTICATED_ROUTES: readonly string[] = [
  "/api/payouts/reconcile",
];

/** The login surface itself must be reachable while unauthenticated. */
export const PUBLIC_PATHS: readonly string[] = [
  "/login",
  "/api/operator/login",
];

/**
 * Should this request path be blocked unless the caller has an operator session?
 * S2S webhooks, self-authenticated machine routes, and the login surface are
 * exempt; everything else is gated (default-deny).
 */
export function isOperatorGated(pathname: string): boolean {
  if (S2S_ROUTES.includes(pathname)) return false;
  if (SELF_AUTHENTICATED_ROUTES.includes(pathname)) return false;
  if (PUBLIC_PATHS.includes(pathname)) return false;
  if (pathname.startsWith("/_next") || pathname.startsWith("/favicon")) {
    return false;
  }
  return true;
}
