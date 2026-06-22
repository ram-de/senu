import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalize,
  checksumPayload,
  decryptPii,
  encryptPii,
  resolvePiiKey,
  signPayload,
  verifySignature,
} from "../src/index.js";

const SECRET = "crypto-test-secret";

describe("canonicalize", () => {
  it("sorts object keys and drops insignificant whitespace", () => {
    expect(canonicalize({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });

  it("recurses into nested objects and arrays deterministically", () => {
    expect(canonicalize({ b: [3, { d: 4, c: 5 }], a: 1 })).toBe(
      '{"a":1,"b":[3,{"c":5,"d":4}]}',
    );
  });

  it("serializes primitives and null faithfully", () => {
    expect(canonicalize(null)).toBe("null");
    expect(canonicalize(42)).toBe("42");
    expect(canonicalize("x")).toBe('"x"');
    expect(canonicalize(true)).toBe("true");
    expect(canonicalize([])).toBe("[]");
    expect(canonicalize({})).toBe("{}");
  });

  // P1-3: the canonicalizer must not drop dangerous keys. Parsing JSON with a
  // `__proto__` key makes it a REAL own property; the canonical string must
  // include it (otherwise it is excluded from the signed/checksummed bytes).
  it("faithfully includes __proto__ / constructor / prototype keys", () => {
    const raw = `{"__proto__":{"x":1},"constructor":"c","prototype":"p","a":1}`;
    const obj = JSON.parse(raw);
    const canon = canonicalize(obj);

    expect(canon).toContain('"__proto__":');
    expect(canon).toContain('"constructor":"c"');
    expect(canon).toContain('"prototype":"p"');
    // Fully deterministic (sorted) form.
    expect(canon).toBe(
      '{"__proto__":{"x":1},"a":1,"constructor":"c","prototype":"p"}',
    );
  });

  it("does not pollute the global Object prototype via a __proto__ key", () => {
    const obj = JSON.parse(`{"__proto__":{"polluted":true}}`);
    canonicalize(obj);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(({} as any).polluted).toBeUndefined();
  });
});

describe("signPayload / checksumPayload — __proto__ tamper resistance", () => {
  it("two payloads differing ONLY in a __proto__ key produce different signatures", () => {
    const a = JSON.parse(`{"a":1,"__proto__":{"x":1}}`);
    const b = JSON.parse(`{"a":1,"__proto__":{"x":2}}`);
    expect(signPayload(SECRET, a)).not.toBe(signPayload(SECRET, b));
  });

  it("two payloads differing ONLY in a __proto__ key produce different checksums", () => {
    const a = JSON.parse(`{"a":1,"__proto__":{"x":1}}`);
    const b = JSON.parse(`{"a":1,"__proto__":{"x":2}}`);
    expect(checksumPayload(a)).not.toBe(checksumPayload(b));
  });

  it("differing in constructor / prototype keys also changes the signature", () => {
    const a = JSON.parse(`{"a":1,"constructor":"x","prototype":"y"}`);
    const b = JSON.parse(`{"a":1,"constructor":"z","prototype":"y"}`);
    expect(signPayload(SECRET, a)).not.toBe(signPayload(SECRET, b));
  });

  it("a signature over a __proto__-bearing payload round-trips through verifySignature", () => {
    const payload = JSON.parse(`{"a":1,"__proto__":{"x":1}}`);
    const sig = signPayload(SECRET, payload);
    expect(verifySignature(SECRET, payload, sig)).toBe(true);
  });
});

// Build #8: reversible PII encryption for opt-in WhatsApp alerts. AES-256-GCM
// (confidentiality + integrity), AAD-bound to the row, key resolved from env.
describe("encryptPii / decryptPii (build #8 — AES-256-GCM)", () => {
  const KEY = randomBytes(32);
  const AAD = "participant-alert-phone:v1:p_123";
  const PHONE = "+919876543210";

  it("round-trips a phone number through encrypt → decrypt with the same key + AAD", () => {
    const env = encryptPii(PHONE, KEY, AAD);
    expect(decryptPii(env, KEY, AAD)).toBe(PHONE);
  });

  it("emits the exact aes-256-gcm:v1:<iv>:<tag>:<ct> envelope shape", () => {
    const env = encryptPii(PHONE, KEY, AAD);
    const parts = env.split(":");
    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe("aes-256-gcm");
    expect(parts[1]).toBe("v1");
    // base64url parts (no +, /, or = padding).
    for (const p of parts.slice(2)) expect(p).toMatch(/^[A-Za-z0-9_-]+$/);
    // The ciphertext never contains the plaintext.
    expect(env).not.toContain(PHONE);
    expect(env).not.toContain("9876543210");
  });

  it("uses a fresh random IV per call (same plaintext → different envelopes)", () => {
    const a = encryptPii(PHONE, KEY, AAD);
    const b = encryptPii(PHONE, KEY, AAD);
    expect(a).not.toBe(b);
    // ...but both decrypt back to the same plaintext.
    expect(decryptPii(a, KEY, AAD)).toBe(PHONE);
    expect(decryptPii(b, KEY, AAD)).toBe(PHONE);
  });

  it("fails to decrypt with the WRONG key (auth tag mismatch)", () => {
    const env = encryptPii(PHONE, KEY, AAD);
    expect(() => decryptPii(env, randomBytes(32), AAD)).toThrow();
  });

  it("fails to decrypt with a MISMATCHED AAD (ciphertext can't cross rows)", () => {
    const env = encryptPii(PHONE, KEY, AAD);
    expect(() =>
      decryptPii(env, KEY, "participant-alert-phone:v1:p_OTHER"),
    ).toThrow();
  });

  it("fails to decrypt a TAMPERED ciphertext", () => {
    const env = encryptPii(PHONE, KEY, AAD);
    const parts = env.split(":");
    // Flip a byte of the ciphertext (last segment).
    const ct = Buffer.from(parts[4]!, "base64url");
    ct[0] = ct[0]! ^ 0xff;
    parts[4] = ct.toString("base64url");
    expect(() => decryptPii(parts.join(":"), KEY, AAD)).toThrow();
  });

  it("fails to decrypt a TAMPERED auth tag", () => {
    const env = encryptPii(PHONE, KEY, AAD);
    const parts = env.split(":");
    const tag = Buffer.from(parts[3]!, "base64url");
    tag[0] = tag[0]! ^ 0xff;
    parts[3] = tag.toString("base64url");
    expect(() => decryptPii(parts.join(":"), KEY, AAD)).toThrow();
  });

  it("rejects a malformed envelope (wrong part count / unsupported version)", () => {
    expect(() => decryptPii("not-an-envelope", KEY, AAD)).toThrow();
    expect(() =>
      decryptPii("aes-256-gcm:v2:a:b:c", KEY, AAD),
    ).toThrow(/unsupported/);
  });

  it("encrypt/decrypt reject a non-32-byte key length", () => {
    expect(() => encryptPii(PHONE, randomBytes(16), AAD)).toThrow(/32 bytes/);
    const env = encryptPii(PHONE, KEY, AAD);
    expect(() => decryptPii(env, randomBytes(31), AAD)).toThrow(/32 bytes/);
  });
});

describe("resolvePiiKey (build #8 — env key resolver)", () => {
  it("returns a 32-byte Buffer for a valid base64 32-byte key", () => {
    const key = randomBytes(32);
    const env = { SENU_PII_ENC_KEY: key.toString("base64") };
    const resolved = resolvePiiKey(env);
    expect(resolved.length).toBe(32);
    expect(resolved.equals(key)).toBe(true);
  });

  it("HARD-FAILS when the key is absent", () => {
    expect(() => resolvePiiKey({})).toThrow(/SENU_PII_ENC_KEY is not set/);
  });

  it("HARD-FAILS when the decoded key is not exactly 32 bytes", () => {
    const short = { SENU_PII_ENC_KEY: randomBytes(16).toString("base64") };
    expect(() => resolvePiiKey(short)).toThrow(/exactly 32 bytes/);
    const long = { SENU_PII_ENC_KEY: randomBytes(48).toString("base64") };
    expect(() => resolvePiiKey(long)).toThrow(/exactly 32 bytes/);
  });

  it("a resolved key round-trips encrypt/decrypt end-to-end", () => {
    const env = { SENU_PII_ENC_KEY: randomBytes(32).toString("base64") };
    const key = resolvePiiKey(env);
    const phone = "+919876543210";
    const aad = "participant-alert-phone:v1:p_999";
    const envelope = encryptPii(phone, key, aad);
    expect(decryptPii(envelope, key, aad)).toBe(phone);
  });
});
