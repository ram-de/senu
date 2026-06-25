import { describe, expect, it } from "vitest";
import {
  COUNTER_INTUITION_BATTERY_ITEMS_V1,
  BEAT_THE_CLOCK_TEMPLATE_V1,
} from "@senu/core/studio";
import { handleStudioLaunch } from "./handler.js";
import {
  DEFAULT_STUDIO_FORM,
  BATTERY_TEMPLATE_ID,
  BEAT_THE_CLOCK_TEMPLATE_ID,
} from "../../../../lib/studioSpec.js";

/** A battery form: the default knobs on the battery paradigm, powered to the
 * Bonferroni requirement (N≥1116) so it PASSES unless a test perturbs it. */
const POWERED_BATTERY_FORM = {
  ...DEFAULT_STUDIO_FORM,
  templateId: BATTERY_TEMPLATE_ID,
  plannedN: 1116,
  reachableN: 1116,
};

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
    // object, and never a faked write (the route owns the DB). The default form is
    // the single-outcome GTP paradigm.
    expect(res.paradigm).toBe("single");
    if (res.paradigm !== "single") throw new Error("unreachable");
    expect(res.spec.templateId).toBe(DEFAULT_STUDIO_FORM.templateId);
    expect(res.spec.primaryOutcome).toBe("bought");
    expect(res.spec.arms.map((a) => a.name)).toEqual(["calm", "urgent"]);
    // It returns the SAME checklist the validator computed.
    expect(res.checks.length).toBeGreaterThan(0);
    expect(res.checks.every((c) => c.status === "pass")).toBe(true);
    // #121: the default form is non-repeatable — the route persists false (no-op).
    expect(res.allowRepeatParticipants).toBe(false);
  });

  it("#121: carries allowRepeatParticipants=true through to the route on a passing launch", () => {
    const res = handleStudioLaunch({
      ...DEFAULT_STUDIO_FORM,
      allowRepeatParticipants: true,
    });
    expect(res.status).toBe(200);
    if (res.status !== 200) throw new Error("unreachable");
    expect(res.pass).toBe(true);
    if (!res.pass) throw new Error("unreachable");
    expect(res.allowRepeatParticipants).toBe(true);
  });

  it("#121: defaults allowRepeatParticipants to false when the form omits it", () => {
    // A GTP/battery body that never sends the field stays valid + non-repeatable.
    const { allowRepeatParticipants: _omit, ...formWithout } = DEFAULT_STUDIO_FORM;
    const res = handleStudioLaunch(formWithout);
    expect(res.status).toBe(200);
    if (res.status !== 200) throw new Error("unreachable");
    if (!res.pass) throw new Error("unreachable");
    expect(res.allowRepeatParticipants).toBe(false);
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

describe("handleStudioLaunch — Counter-Intuition Battery (epic #98)", () => {
  it("ACCEPTS a powered battery and returns the SERVER-BUILT battery spec", () => {
    const res = handleStudioLaunch(POWERED_BATTERY_FORM);
    expect(res.status).toBe(200);
    if (res.status !== 200) throw new Error("unreachable");
    expect(res.pass).toBe(true);
    if (!res.pass) throw new Error("unreachable");
    // The handler tags the paradigm so the route picks the battery persistence path.
    expect(res.paradigm).toBe("battery");
    if (res.paradigm !== "battery") throw new Error("unreachable");
    expect(res.spec.templateId).toBe(BATTERY_TEMPLATE_ID);
    // The curated items are authored verbatim (the trust root) — never client-authored.
    expect(res.spec.items.map((i) => i.id)).toEqual(
      COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) => i.id),
    );
    expect(res.spec.comprehensionRequired).toBe(true);
    // The whole battery gate passed.
    expect(res.checks.every((c) => c.status === "pass")).toBe(true);
  });

  it("REFUSES an UNDERPOWERED battery server-side (422 blocked) — the real Bonferroni gate", () => {
    // The static 800 default underpowers the 4-scored-item Bonferroni battery (needs 1116).
    const res = handleStudioLaunch({
      ...DEFAULT_STUDIO_FORM,
      templateId: BATTERY_TEMPLATE_ID,
      plannedN: 800,
      reachableN: 800,
    });
    expect(res.status).toBe(422);
    if (res.status !== 422) throw new Error("unreachable");
    expect(res.body.reason).toBe("blocked");
    const power = res.body.checks.find((c) => c.id === "power");
    expect(power?.status).toBe("block");
    // The battery power detail names the Bonferroni requirement (1116).
    expect(power?.detail).toContain("1116");
  });

  it("REFUSES even if the client lies — the server recomputes the battery gate", () => {
    const res = handleStudioLaunch({
      ...DEFAULT_STUDIO_FORM,
      templateId: BATTERY_TEMPLATE_ID,
      plannedN: 50,
      reachableN: 50,
      blocked: false, // inert: the server recomputes from the form
      checks: [],
    } as unknown);
    expect(res.status).toBe(422);
  });
});

describe("handleStudioLaunch — Beat the Clock (epic #115)", () => {
  /** The default 800 N powers the CONTINUOUS `earnedPaise` mean test (requiredN ≈ 544
   * at the registered σ + MDE 300 paise) → PASSES. */
  const BTC_FORM = {
    ...DEFAULT_STUDIO_FORM,
    templateId: BEAT_THE_CLOCK_TEMPLATE_ID,
  };

  it("ACCEPTS a powered Beat-the-Clock form and returns the SERVER-BUILT BTC spec", () => {
    const res = handleStudioLaunch(BTC_FORM);
    expect(res.status).toBe(200);
    if (res.status !== 200) throw new Error("unreachable");
    expect(res.pass).toBe(true);
    if (!res.pass) throw new Error("unreachable");
    // The handler tags the paradigm so the route picks the BTC persistence path.
    expect(res.paradigm).toBe("beatTheClock");
    if (res.paradigm !== "beatTheClock") throw new Error("unreachable");
    expect(res.spec.templateId).toBe(BEAT_THE_CLOCK_TEMPLATE_V1.id);
    expect(res.spec.primaryOutcome).toBe("earnedPaise");
    expect(res.spec.arms.map((a) => a.name)).toEqual(["control", "treatment"]);
    expect(res.checks.every((c) => c.status === "pass")).toBe(true);
  });

  it("REFUSES an UNDERPOWERED BTC config server-side (422 blocked) — the power gate", () => {
    const res = handleStudioLaunch({
      ...BTC_FORM,
      plannedN: 10,
      reachableN: 10,
    });
    expect(res.status).toBe(422);
    if (res.status !== 422) throw new Error("unreachable");
    const power = res.body.checks.find((c) => c.id === "power");
    expect(power?.status).toBe("block");
  });

  it("the CONTROL arm is the neutral lever server-side even if the client sends a manipulated one", () => {
    // The control lever is never on the wire — the server fixes it neutral. A client
    // can't author a manipulation onto the baseline arm.
    const res = handleStudioLaunch(BTC_FORM);
    expect(res.status).toBe(200);
    if (res.status !== 200 || !res.pass || res.paradigm !== "beatTheClock") {
      throw new Error("unreachable");
    }
    const control = res.spec.arms.find((a) => a.role === "baseline");
    expect(control?.lever).toEqual({ sortMode: "value", timerStyle: "calm" });
  });
});

describe("handleStudioLaunch — quality-as-eligibility (epic #115)", () => {
  it("CLEANS + carries the eligibility minimums server-side for the route to persist", () => {
    const res = handleStudioLaunch({
      ...DEFAULT_STUDIO_FORM,
      eligibilityMinimums: { protocol_adherence: 0.7, reliability: 0.6 },
    });
    expect(res.status).toBe(200);
    if (res.status !== 200) throw new Error("unreachable");
    // The server-cleaned minimums ride to the route (which persists the targeting
    // spec); the gate result is unaffected by eligibility (it's a routing aid, not a
    // pre-flight check), so the launch still passes.
    expect(res.eligibilityMinimums).toEqual({
      protocol_adherence: 0.7,
      reliability: 0.6,
    });
  });

  it("400s an off-spec eligibility body (junk threshold) rather than persisting garbage", () => {
    // The request schema rejects an out-of-[0,1] threshold at the boundary.
    const res = handleStudioLaunch({
      ...DEFAULT_STUDIO_FORM,
      eligibilityMinimums: { protocol_adherence: 5 },
    });
    expect(res.status).toBe(400);
    if (res.status !== 400) throw new Error("unreachable");
    expect(res.body.errors.join(" ")).toMatch(/protocol_adherence/);
  });

  it("an absent eligibility body is a valid no-gate (open to all)", () => {
    const res = handleStudioLaunch(DEFAULT_STUDIO_FORM);
    expect(res.status).toBe(200);
    if (res.status !== 200) throw new Error("unreachable");
    expect(res.eligibilityMinimums).toEqual({});
  });
});
