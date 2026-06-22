import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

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

// ---------------------------------------------------------------------------
// Reversible PII encryption (build #8 — opt-in WhatsApp alerts).
//
// A7 keeps PII OUT of the DB by default (only salted SHA-256 hashes). The WhatsApp
// alert feature is the ONE place that needs a CONTACTABLE number back, so for the
// small set of opt-in participants we store the E.164 ENCRYPTED — never raw, never
// hashed-only (a hash isn't reversible, you can't message it). AES-256-GCM gives
// confidentiality + integrity (the GCM tag is a MAC; tampering fails decryption),
// and the AAD binds each ciphertext to its row (participant id) so a copied
// envelope can't be replayed onto another participant.
//
// The plaintext phone is NEVER logged here or anywhere downstream.
// ---------------------------------------------------------------------------

/** Algorithm + key-version prefix of the encryption envelope (rotation seam). */
const PII_ENC_ALGO = "aes-256-gcm";
const PII_ENC_VERSION = "v1";
/** GCM standard 96-bit (12-byte) IV. */
const GCM_IV_BYTES = 12;
/** GCM auth tag length in bytes (128-bit). */
const GCM_TAG_BYTES = 16;
/** AES-256 key length in bytes. */
const PII_KEY_BYTES = 32;

function toB64Url(buf: Buffer): string {
  return buf.toString("base64url");
}

function fromB64Url(s: string): Buffer {
  return Buffer.from(s, "base64url");
}

/**
 * Encrypt PII (e.g. an E.164 phone) with AES-256-GCM, binding it to `aad` so the
 * ciphertext can't be lifted onto a different row. Returns a self-describing
 * envelope string:
 *
 *   `aes-256-gcm:v1:<iv_b64url>:<tag_b64url>:<ciphertext_b64url>`
 *
 * The `v1` key-version is carried so a future key rotation can decrypt old
 * envelopes while writing new ones under a new version. A fresh random 12-byte IV
 * is generated per call (never reused for a given key). NEVER log `plaintext`.
 */
export function encryptPii(plaintext: string, key: Buffer, aad: string): string {
  if (key.length !== PII_KEY_BYTES) {
    throw new Error("encryptPii: key must be 32 bytes (AES-256)");
  }
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv(PII_ENC_ALGO, key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    PII_ENC_ALGO,
    PII_ENC_VERSION,
    toB64Url(iv),
    toB64Url(tag),
    toB64Url(ciphertext),
  ].join(":");
}

/**
 * Decrypt a `encryptPii` envelope. Verifies the GCM auth tag bound to `aad`:
 * a wrong key, a mismatched AAD, or a tampered ciphertext/tag/IV all throw (the
 * authenticated decryption fails), so a forged or copied envelope is UNUSABLE
 * rather than silently returning garbage. NEVER log the returned plaintext.
 */
export function decryptPii(envelope: string, key: Buffer, aad: string): string {
  if (key.length !== PII_KEY_BYTES) {
    throw new Error("decryptPii: key must be 32 bytes (AES-256)");
  }
  const parts = envelope.split(":");
  if (parts.length !== 5) {
    throw new Error("decryptPii: malformed envelope");
  }
  const [algo, version, ivB64, tagB64, ctB64] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (algo !== PII_ENC_ALGO || version !== PII_ENC_VERSION) {
    throw new Error(`decryptPii: unsupported envelope ${algo}:${version}`);
  }
  const iv = fromB64Url(ivB64);
  const tag = fromB64Url(tagB64);
  const ciphertext = fromB64Url(ctB64);
  if (iv.length !== GCM_IV_BYTES || tag.length !== GCM_TAG_BYTES) {
    throw new Error("decryptPii: bad iv/tag length");
  }
  const decipher = createDecipheriv(PII_ENC_ALGO, key, iv);
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  // `final()` throws if the tag doesn't authenticate (wrong key / AAD / tamper).
  const plaintext = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);
  return plaintext.toString("utf8");
}

/**
 * Resolve the 32-byte AES-256 PII encryption key from the environment
 * (`SENU_PII_ENC_KEY`, base64-encoded). HARD-FAILS unless the decoded key is
 * EXACTLY 32 bytes — a short/empty/mis-encoded key must never silently weaken the
 * cipher (mirrors the build-#2 `requireSecret` discipline). This is DISTINCT from
 * the hashPii salt (`SENU_PII_SALT`): hashing is one-way, this key is reversible.
 */
export function resolvePiiKey(env: Record<string, string | undefined>): Buffer {
  const raw = env.SENU_PII_ENC_KEY;
  if (!raw) {
    throw new Error("SENU_PII_ENC_KEY is not set (32-byte base64 AES-256 key)");
  }
  const key = Buffer.from(raw, "base64");
  if (key.length !== PII_KEY_BYTES) {
    throw new Error(
      `SENU_PII_ENC_KEY must decode to exactly ${PII_KEY_BYTES} bytes (got ${key.length})`,
    );
  }
  return key;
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
