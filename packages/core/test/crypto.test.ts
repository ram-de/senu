import { describe, expect, it } from "vitest";
import {
  canonicalize,
  checksumPayload,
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
