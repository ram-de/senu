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

/**
 * The BASE secret for the panel-export pseudonym (build #9, A7). The actual
 * per-export salt is derived from this PLUS the study id PLUS a per-run nonce
 * (see the export route), so each export run mints a fresh, non-joinable token
 * space and a token can never be reversed without this secret. HARD-FAILS in
 * prod if unset — a known/empty salt would make the join token brute-forceable
 * back to a participant id, defeating the anonymization.
 */
export function panelExportSaltBase(): string {
  return requireSecret(
    "SENU_PANEL_EXPORT_SALT",
    "dev-only-insecure-panel-export-salt-change-me",
  );
}

/**
 * The public ORIGIN of the participant PWA — used to mint a Study Studio launch's
 * task URL (`<origin>/game/<studyId>`, the first-party game runtime). The shared
 * `buildLaunchUrl` does `new URL(taskUrl)`, which throws on a relative path, so
 * the minted URL must be absolute.
 *
 * HARD-FAILS in production when unset (NOT a secret, but a fail-CLOSED config): a
 * launch PERMANENTLY writes this origin into `studies.task_url`, so defaulting to
 * `localhost:3000` in prod would mint participant launch links that 404 forever.
 * The localhost default keeps the local dev launch loop runnable. Mirrors the PWA's
 * own `SENU_PWA_BASE_URL` for dev parity.
 */
export function pwaBaseUrl(): string {
  const v = process.env.SENU_PWA_BASE_URL;
  if (v) return v;
  if (isProd()) {
    throw new Error(
      "SENU_PWA_BASE_URL must be set in production (a Studio launch persists the PWA origin into studies.task_url; localhost would mint dead launch links)",
    );
  }
  return "http://localhost:3000";
}
