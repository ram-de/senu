import { describe, expect, it } from "vitest";
import { signSession, verifySession } from "../src/index.js";

const SECRET = "session-test-secret-at-least-32-bytes-long!";

describe("session (jose JWT)", () => {
  it("round-trips a verified-stage session", async () => {
    const token = await signSession(
      { stage: "verified", phone: "+919876543210" },
      SECRET,
    );
    const claims = await verifySession(token, SECRET);
    expect(claims).not.toBeNull();
    expect(claims?.stage).toBe("verified");
    expect(claims?.phone).toBe("+919876543210");
    expect(claims?.participantId).toBeUndefined();
  });

  it("round-trips a participant-stage session with an id", async () => {
    const token = await signSession(
      { stage: "participant", phone: "+919876543210", participantId: "p_1" },
      SECRET,
    );
    const claims = await verifySession(token, SECRET);
    expect(claims?.stage).toBe("participant");
    expect(claims?.participantId).toBe("p_1");
  });

  it("rejects a token signed with a different secret", async () => {
    const token = await signSession(
      { stage: "verified", phone: "+919876543210" },
      SECRET,
    );
    expect(await verifySession(token, "a-different-secret-value-here-too!!")).toBeNull();
  });

  it("rejects an expired token", async () => {
    const token = await signSession(
      { stage: "verified", phone: "+919876543210" },
      SECRET,
      "-1s",
    );
    expect(await verifySession(token, SECRET)).toBeNull();
  });

  it("rejects garbage", async () => {
    expect(await verifySession("not.a.jwt", SECRET)).toBeNull();
  });
});
