import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * Canonical serialization + HMAC for the S2S completion webhook (A1).
 *
 * The task backend (Split the Loot) and Senu must agree byte-for-byte on what
 * gets signed. We canonicalize JSON with recursively sorted object keys and no
 * insignificant whitespace, then HMAC-SHA256 it with the shared per-study secret.
 */

/**
 * Deterministically serialize a JSON value: object keys sorted, no extra space.
 *
 * We serialize manually rather than building a sorted intermediate object. The
 * old approach (`out[key] = …`) assigned the value through a property setter,
 * so a JSON key named `__proto__` (or `constructor`/`prototype`) was either
 * routed onto the prototype chain or silently dropped from the resulting
 * object — and therefore vanished from the signed/checksummed string. An
 * attacker could then inject `{"__proto__": …}` into `payload` without changing
 * the HMAC or `payload_checksum`. Manual serialization has no assignment sink,
 * so ALL own enumerable string keys (including the dangerous ones) are faithful.
 */
export function canonicalize(value: unknown): string {
  return serialize(value);
}

function serialize(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    return `[${value.map(serialize).join(",")}]`;
  }
  if (typeof value === "object") {
    // `Object.keys` returns own enumerable string keys; when a JSON document
    // contains a literal `"__proto__"` key, `JSON.parse` makes it a real own
    // data property (not a prototype mutation), so it is included here.
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const parts = keys.map(
      (key) => `${JSON.stringify(key)}:${serialize(obj[key])}`,
    );
    return `{${parts.join(",")}}`;
  }
  // Primitives (string / number / boolean) — JSON.stringify handles escaping
  // and number formatting; matches the previous behaviour byte-for-byte.
  return JSON.stringify(value);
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
 * Constant-time equality of two secrets (e.g. a presented operator token vs the
 * configured one, build #5). Avoids a length/early-return timing oracle: unequal
 * lengths short-circuit (the length itself is not the secret), equal lengths are
 * compared with `timingSafeEqual`.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * Salted SHA-256 hash for PII (phone / VPA) — A7. Never store raw PII; hash it
 * with the deployment salt before it touches the DB.
 */
export function hashPii(value: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${value}`).digest("hex");
}

/**
 * Verify a Razorpay webhook signature (build #4). Razorpay signs the RAW request
 * body with HMAC-SHA256 using the webhook secret and sends the hex digest in the
 * `X-Razorpay-Signature` header. We recompute over the raw bytes (NOT a re-
 * serialized parse — re-serialization would change the bytes and break the MAC)
 * and compare in constant time. A bad/missing signature ⇒ reject; an unsigned
 * webhook can never move the payout state machine.
 */
export function verifyRazorpayWebhook(
  secret: string,
  rawBody: string,
  presented: string,
): boolean {
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(presented, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
