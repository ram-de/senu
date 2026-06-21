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

/** The login surface itself must be reachable while unauthenticated. */
export const PUBLIC_PATHS: readonly string[] = [
  "/login",
  "/api/operator/login",
];

/**
 * Should this request path be blocked unless the caller has an operator session?
 * S2S webhooks and the login surface are exempt; everything else is gated.
 */
export function isOperatorGated(pathname: string): boolean {
  if (S2S_ROUTES.includes(pathname)) return false;
  if (PUBLIC_PATHS.includes(pathname)) return false;
  if (pathname.startsWith("/_next") || pathname.startsWith("/favicon")) {
    return false;
  }
  return true;
}
