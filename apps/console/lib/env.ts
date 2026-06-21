/**
 * Server-side env access for the operator console (build #5). Centralizes the
 * required secrets so a missing var fails loudly at the call site.
 *
 * SENU_OPERATOR_SESSION_SECRET — HS256 key for the operator session cookie.
 * OPERATOR_TOKEN               — the shared operator password/token checked at /login.
 * DATABASE_URL                 — Postgres; the console read pages need a real DB.
 *
 * The participant PWA's S2S routes (/api/complete, /api/payouts/webhook) carry
 * their OWN HMAC secrets and are NOT gated by the operator session — see
 * lib/auth.ts.
 */

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

export function isProd(): boolean {
  return process.env.NODE_ENV === "production";
}

/**
 * A secret that MUST be real in production. The hardcoded fallback only keeps
 * `next dev` runnable without a `.env`; in production a missing var is a HARD
 * failure (mirrors the build-#2 `requireSecret` rule + the payout deps
 * hard-fail). A fail-open default in prod would let anyone forge an operator
 * session cookie — the whole admin surface — so we refuse to serve the gate
 * without it.
 */
function requireSecret(name: string, devFallback: string): string {
  const v = process.env[name];
  if (v) return v;
  if (isProd()) {
    throw new Error(`${name} must be set in production (no insecure fallback)`);
  }
  return devFallback;
}

export function operatorSessionSecret(): string {
  return requireSecret(
    "SENU_OPERATOR_SESSION_SECRET",
    "dev-only-insecure-operator-session-secret-change-me",
  );
}

/**
 * The shared operator token/password checked at /login. HARD-FAILS in prod if
 * unset: an operator gate with no credential would be no gate at all.
 */
export function operatorToken(): string {
  return requireSecret("OPERATOR_TOKEN", "dev-only-operator-token");
}
