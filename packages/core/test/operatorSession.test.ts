import { describe, expect, it } from "vitest";
import {
  constantTimeEqual,
  signOperatorSession,
  signSession,
  verifyOperatorSession,
  verifySession,
} from "../src/index.js";

const SECRET = "operator-session-test-secret-at-least-32-bytes!";

describe("operator session (jose JWT, build #5)", () => {
  it("round-trips an operator session", async () => {
    const token = await signOperatorSession({ operator: "operator" }, SECRET);
    const claims = await verifyOperatorSession(token, SECRET);
    expect(claims).not.toBeNull();
    expect(claims?.operator).toBe("operator");
  });

  it("rejects a token signed with a different secret", async () => {
    const token = await signOperatorSession({ operator: "operator" }, SECRET);
    expect(
      await verifyOperatorSession(token, "a-completely-different-secret-value!!"),
    ).toBeNull();
  });

  it("rejects an expired token", async () => {
    const token = await signOperatorSession(
      { operator: "operator" },
      SECRET,
      "-1s",
    );
    expect(await verifyOperatorSession(token, SECRET)).toBeNull();
  });

  it("rejects garbage", async () => {
    expect(await verifyOperatorSession("not.a.jwt", SECRET)).toBeNull();
  });

  // The audience split is the gate: a participant token must NEVER authenticate
  // as an operator (and vice versa), even when signed with the same secret.
  it("does NOT accept a participant token as an operator session", async () => {
    const participant = await signSession(
      { stage: "participant", phone: "+919876543210", participantId: "p_1" },
      SECRET,
    );
    expect(await verifyOperatorSession(participant, SECRET)).toBeNull();
  });

  it("does NOT accept an operator token as a participant session", async () => {
    const operator = await signOperatorSession({ operator: "operator" }, SECRET);
    expect(await verifySession(operator, SECRET)).toBeNull();
  });
});

describe("constantTimeEqual", () => {
  it("is true for equal strings", () => {
    expect(constantTimeEqual("hunter2-token", "hunter2-token")).toBe(true);
  });
  it("is false for different strings of equal length", () => {
    expect(constantTimeEqual("hunter2-token", "hunter2-toked")).toBe(false);
  });
  it("is false for different-length strings", () => {
    expect(constantTimeEqual("short", "much-longer-token")).toBe(false);
  });
});
