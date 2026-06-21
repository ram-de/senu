import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * Canonical serialization + HMAC for the S2S completion webhook (A1).
 *
 * The task backend (Split the Loot) and Senu must agree byte-for-byte on what
 * gets signed. We canonicalize JSON with recursively sorted object keys and no
 * insignificant whitespace, then HMAC-SHA256 it with the shared per-study secret.
 */

/** Deterministically serialize a JSON value: object keys sorted, no extra space. */
export function canonicalize(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortDeep);
  }
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      out[key] = sortDeep(obj[key]);
    }
    return out;
  }
  return value;
}

/** HMAC-SHA256 hex signature over the canonical serialization of `payload`. */
export function signPayload(secret: string, payload: unknown): string {
  return createHmac("sha256", secret).update(canonicalize(payload)).digest("hex");
}

/** Constant-time comparison of a presented signature against the expected one. */
export function verifySignature(
  secret: string,
  payload: unknown,
  presented: string,
): boolean {
  const expected = signPayload(secret, payload);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(presented, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** SHA-256 hex checksum of the canonical serialization of `payload`. */
export function checksumPayload(payload: unknown): string {
  return createHash("sha256").update(canonicalize(payload)).digest("hex");
}

/**
 * Salted SHA-256 hash for PII (phone / VPA) — A7. Never store raw PII; hash it
 * with the deployment salt before it touches the DB.
 */
export function hashPii(value: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${value}`).digest("hex");
}
