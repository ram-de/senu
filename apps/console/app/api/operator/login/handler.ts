import { constantTimeEqual } from "@senu/core";

/**
 * Pure login decision (build #5). Compares a presented operator token against
 * the configured one in CONSTANT TIME (no length/early-return timing oracle).
 * The route wraps this, mints the session on success, and sets the cookie.
 *
 * Kept pure (no cookies / no env reads) so the credential check is unit-testable
 * without a Next request context.
 */
export function checkOperatorLogin(
  presented: string | undefined | null,
  expected: string,
): { ok: true } | { ok: false; reason: "missing_token" | "invalid_token" } {
  if (!presented) return { ok: false, reason: "missing_token" };
  if (!constantTimeEqual(presented, expected)) {
    return { ok: false, reason: "invalid_token" };
  }
  return { ok: true };
}
