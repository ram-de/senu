/**
 * Server-side env access for the PWA. Centralizes the required secrets so a
 * missing var fails loudly at the call site, not as a silent wrong-behavior.
 *
 * SENU_SESSION_SECRET — HS256 key for the participant session cookie.
 * SENU_PII_SALT       — deployment salt for hashPii (phone/VPA), A7.
 * SENU_OTP_SALT       — salt for hashing OTP codes (distinct from PII salt).
 * SENU_OTP_PROVIDER   — "whatsapp" | (default) "dev".
 * WHATSAPP_*          — Meta WhatsApp Cloud API creds (when provider=whatsapp).
 * DATABASE_URL        — Postgres; absent in dev → in-memory store (see otp store).
 */

import { resolvePiiKey } from "@senu/core";

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

export function isProd(): boolean {
  return process.env.NODE_ENV === "production";
}

/**
 * A secret/salt that MUST be real in production. The hardcoded fallback only
 * keeps `next dev` runnable without a `.env`; in production a missing var is a
 * hard failure (codex P0). A fail-open default in prod would let anyone forge a
 * session cookie (→ OTP bypass) or make PII/OTP hashes deterministic across
 * default installs, so we refuse to boot the request path without it.
 */
function requireSecret(name: string, devFallback: string): string {
  const v = process.env[name];
  if (v) return v;
  if (isProd()) {
    throw new Error(`${name} must be set in production (no insecure fallback)`);
  }
  return devFallback;
}

export function sessionSecret(): string {
  return requireSecret(
    "SENU_SESSION_SECRET",
    "dev-only-insecure-session-secret-change-me",
  );
}

export function piiSalt(): string {
  return requireSecret("SENU_PII_SALT", "dev-only-pii-salt");
}

export function otpSalt(): string {
  return requireSecret("SENU_OTP_SALT", "dev-only-otp-salt");
}

/**
 * The 32-byte AES-256 PII encryption key (build #8 — opt-in WhatsApp alerts),
 * base64 in `SENU_PII_ENC_KEY`. DISTINCT from the one-way `piiSalt`: this key is
 * reversible (it encrypts the contactable phone for opted-in participants).
 * `resolvePiiKey` HARD-FAILS unless it decodes to exactly 32 bytes. The all-zero
 * dev fallback exists ONLY so the pure in-memory `next dev`/CI flow runs without a
 * `.env` — it is gated on there being NO `DATABASE_URL`. The moment a real
 * database is attached (prod, staging, preview, or a misconfigured box), the real
 * `SENU_PII_ENC_KEY` is REQUIRED — so opt-in phones are never encrypted under the
 * public zero key and then persisted (build #8 P1a).
 */
export function piiEncKey(): Buffer {
  const raw = process.env.SENU_PII_ENC_KEY;
  if (!raw) {
    // Require the real key whenever PII could actually be persisted: in prod, OR
    // any time a real DB is attached (the zero key must never protect stored PII).
    if (isProd() || process.env.DATABASE_URL) {
      throw new Error(
        "SENU_PII_ENC_KEY must be set whenever a database is attached (32-byte base64 AES-256 key)",
      );
    }
    // Dev-only deterministic zero key — in-memory stores only, never real PII.
    return Buffer.alloc(32, 0);
  }
  return resolvePiiKey(process.env);
}
