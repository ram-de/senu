import { describe, expect, it } from "vitest";
import { checkOperatorLogin } from "./handler.js";

const TOKEN = "operator-secret-token-value";

describe("checkOperatorLogin (build #5)", () => {
  it("accepts the exact token", () => {
    expect(checkOperatorLogin(TOKEN, TOKEN)).toEqual({ ok: true });
  });

  it("rejects a wrong token (invalid_token)", () => {
    expect(checkOperatorLogin("nope", TOKEN)).toEqual({
      ok: false,
      reason: "invalid_token",
    });
  });

  it("rejects an empty / missing token (missing_token)", () => {
    expect(checkOperatorLogin("", TOKEN)).toEqual({
      ok: false,
      reason: "missing_token",
    });
    expect(checkOperatorLogin(undefined, TOKEN)).toEqual({
      ok: false,
      reason: "missing_token",
    });
    expect(checkOperatorLogin(null, TOKEN)).toEqual({
      ok: false,
      reason: "missing_token",
    });
  });

  it("rejects a token that is a prefix of the real one (length-safe)", () => {
    expect(checkOperatorLogin("operator-secret", TOKEN).ok).toBe(false);
  });
});
