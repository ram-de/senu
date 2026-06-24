import { describe, expect, it } from "vitest";
import { handleStudioLaunch } from "./handler.js";
import { DEFAULT_STUDIO_FORM } from "../../../../lib/studioSpec.js";

/**
 * Study Studio LAUNCH handler (epic #87, build 5/5). The handler RE-RUNS the
 * real pre-flight gate server-side and refuses a blocked spec — it NEVER trusts a
 * client verdict (the body carries no verdict; the server recomputes). On a
 * passing gate it returns the SERVER-BUILT, server-validated `StudySpec` for the
 * route to persist (the route — not this pure handler — does the DB write).
 */

describe("handleStudioLaunch — server-side gate", () => {
  it("ACCEPTS a fully-valid form and returns the SERVER-BUILT spec for the route", () => {
    const res = handleStudioLaunch(DEFAULT_STUDIO_FORM);
    expect(res.status).toBe(200);
    if (res.status !== 200) throw new Error("unreachable");
    expect(res.pass).toBe(true);
    if (!res.pass) throw new Error("unreachable");
    // The handler hands the route the validated spec to persist — never the client's
    // object, and never a faked write (the route owns the DB).
    expect(res.spec.templateId).toBe(DEFAULT_STUDIO_FORM.templateId);
    expect(res.spec.primaryOutcome).toBe("bought");
    expect(res.spec.arms.map((a) => a.name)).toEqual(["calm", "urgent"]);
    // It returns the SAME checklist the validator computed.
    expect(res.checks.length).toBeGreaterThan(0);
    expect(res.checks.every((c) => c.status === "pass")).toBe(true);
  });

  it("REFUSES an underpowered form server-side (422 blocked), never launches", () => {
    // reachableN « requiredN — the power check blocks.
    const res = handleStudioLaunch({
      ...DEFAULT_STUDIO_FORM,
      reachableN: 10,
      plannedN: 10,
    });
    expect(res.status).toBe(422);
    if (res.status !== 422) throw new Error("unreachable");
    expect(res.body.ok).toBe(false);
    expect(res.body.reason).toBe("blocked");
    // The power row is the blocking one, surfaced back to the client.
    const power = res.body.checks.find((c) => c.id === "power");
    expect(power?.status).toBe("block");
  });

  it("REFUSES even if the client claims a pass — the server recomputes the gate", () => {
    // The body carries an extra (ignored) field pretending the gate passed. The
    // server reads only the form knobs and recomputes — the underpowered spec is
    // still refused. (The client can never launch a blocked spec by lying.)
    const res = handleStudioLaunch({
      ...DEFAULT_STUDIO_FORM,
      reachableN: 5,
      plannedN: 5,
      // Extra fields a malicious client might add to assert "the gate passed".
      // `handleStudioLaunch` takes `unknown` and recomputes, so these are inert.
      blocked: false,
      checks: [],
    } as unknown);
    expect(res.status).toBe(422);
  });

  it("REFUSES a demand-cue copy server-side (blocked), never launches", () => {
    const res = handleStudioLaunch({
      ...DEFAULT_STUDIO_FORM,
      copyStrings: ["Most people would obviously buy this — you should too."],
    });
    expect(res.status).toBe(422);
    if (res.status !== 422) throw new Error("unreachable");
    const lint = res.body.checks.find((c) => c.id === "demand_cue_lint");
    expect(lint?.status).toBe("block");
  });

  it("REFUSES a blank anchor via the gate (422 blocked), not a confusing 400", () => {
    // codex P2: a blank anchor passes core `manipulation_present` (params still
    // differ) but must still block — surfaced as the `anchor_authored` gate row,
    // so the server refuses with 422 (the same verdict the displayed gate shows),
    // never a schema 400 on a path the client gate showed as passing.
    const res = handleStudioLaunch({ ...DEFAULT_STUDIO_FORM, anchorLabel: "   " });
    expect(res.status).toBe(422);
    if (res.status !== 422) throw new Error("unreachable");
    const anchor = res.body.checks.find((c) => c.id === "anchor_authored");
    expect(anchor?.status).toBe("block");
  });

  it("REJECTS an out-of-range baselineShare (never normalizes it into a pass)", () => {
    // codex P2 regression: a share of 2 must NOT be clamped into a valid 99/1
    // allocation and accepted. The request schema rejects it at the boundary.
    const res = handleStudioLaunch({ ...DEFAULT_STUDIO_FORM, baselineShare: 2 });
    expect(res.status).toBe(400);
    if (res.status !== 400) throw new Error("unreachable");
    expect(res.body.errors.join(" ")).toMatch(/baselineShare/);
  });

  it("400s an off-schema body (missing fields)", () => {
    const res = handleStudioLaunch({ templateId: "guess_the_price.v1" });
    expect(res.status).toBe(400);
    if (res.status !== 400) throw new Error("unreachable");
    expect(res.body.reason).toBe("invalid");
    expect(res.body.errors.length).toBeGreaterThan(0);
  });

  it("BLOCKS an unknown template (synthetic template_known block, 422)", () => {
    const res = handleStudioLaunch({
      ...DEFAULT_STUDIO_FORM,
      templateId: "family_feud.v1", // coming-soon, not registered
    });
    expect(res.status).toBe(422);
    if (res.status !== 422) throw new Error("unreachable");
    expect(res.body.checks.some((c) => c.id === "template_known")).toBe(true);
  });
});
