import { describe, expect, it } from "vitest";
import {
  preFlightCheck,
  type PreFlightCheck,
  type PreFlightOpts,
} from "../src/gameValidator.js";
import type { StudySpec } from "../src/studySpec.js";
import { GUESS_THE_PRICE_TEMPLATE_V1 } from "../src/templates.js";

/** A valid two-arm Guess-the-Price spec (calm baseline / urgent manipulation, §11),
 * mirroring the studySpec fixture but TYPED (preFlightCheck takes a StudySpec). */
function validSpec(over: Partial<StudySpec> = {}): StudySpec {
  return {
    templateId: "guess_the_price.v1",
    arms: [
      { name: "calm", role: "baseline", params: { anchorShown: false } },
      { name: "urgent", role: "manipulation", params: { anchorShown: true } },
    ],
    personaSchema: "guess_the_price.persona.v1",
    behaviorSchema: "guess_the_price.v1",
    randomization: { blockSize: 4, allocation: [0.5, 0.5] },
    power: { mde: 0.1, n: 800, alpha: 0.05 },
    primaryOutcome: "bought",
    ...over,
  };
}

/** Default launch opts: a reachable panel comfortably above requiredN (786 for the
 * max-variance MDE=0.1/α=0.05 case), a comprehension check, and clean copy. */
function opts(over: Partial<PreFlightOpts> = {}): PreFlightOpts {
  return {
    template: GUESS_THE_PRICE_TEMPLATE_V1,
    reachableN: 1000,
    hasComprehensionCheck: true,
    copyStrings: ["Guess what this item costs.", "Submit your best estimate."],
    ...over,
  };
}

function byId(checks: PreFlightCheck[], id: string): PreFlightCheck {
  const c = checks.find((x) => x.id === id);
  if (!c) throw new Error(`no check with id "${id}"`);
  return c;
}

describe("preFlightCheck — fully passing", () => {
  it("passes every check and is not blocked on a sound spec", () => {
    const { checks, blocked } = preFlightCheck(validSpec(), opts());
    expect(blocked).toBe(false);
    expect(checks.every((c) => c.status === "pass")).toBe(true);
    // Stable checklist order/ids for the studio UI.
    expect(checks.map((c) => c.id)).toEqual([
      "schema_valid",
      "randomization",
      "primary_outcome_frozen",
      "power",
      "manipulation_present",
      "firewall_no_leakage",
      "comprehension_gate",
      "demand_cue_lint",
    ]);
  });
});

describe("preFlightCheck — power (the blocking one)", () => {
  it("hand-computed requiredN: MDE 0.1 @ alpha 0.05, two arms, blockSize 4 ⇒ N≥788", () => {
    // perArmEqual = ceil((z_{0.975}+z_{0.8})^2 * (0.25+0.25) / 0.1^2)
    //             = ceil((1.959963985+0.841621234)^2 * 0.5 / 0.01)
    //             = ceil(2.801585219^2 * 0.5 / 0.01) = ceil(392.443...) = 393.
    // Whole-block sizing ([0.5,0.5], blockSize 4 ⇒ 2 per arm per block):
    //   blocksNeeded = ceil(393 / 2) = 197 ; requiredN = 197 * 4 = 788.
    // (786 would be only 196.5 blocks ⇒ 392/arm ⇒ underpowered, so the gate rounds
    //  up to the first realizable full-block total, 788.)
    // reachable 787 < 788 (planned 800 is fine) ⇒ BLOCK on the panel.
    const res = preFlightCheck(validSpec(), opts({ reachableN: 787 }));
    const power = byId(res.checks, "power");
    expect(power.status).toBe("block");
    expect(power.detail).toBe(
      "need N≥788 @ MDE 0.1, reachable 787, planned 800",
    );
    expect(res.blocked).toBe(true);

    // Exactly at the boundary (reachable 788, planned 800) ⇒ passes.
    const atBoundary = preFlightCheck(validSpec(), opts({ reachableN: 788 }));
    expect(byId(atBoundary.checks, "power").status).toBe("pass");
  });

  it("blocks an underpowered study (reachableN « requiredN)", () => {
    const res = preFlightCheck(validSpec(), opts({ reachableN: 50 }));
    const power = byId(res.checks, "power");
    expect(power.status).toBe("block");
    expect(power.detail).toContain("need N≥788");
    expect(power.detail).toContain("reachable 50");
    expect(res.blocked).toBe(true);
  });

  it("blocks when the PLANNED n is below requiredN even with a large panel (codex P1)", () => {
    // Panel is huge (10_000) but the preregistered study plans to stop at n=400 <
    // 788 — underpowered by design. The gate binds on min(reachable, planned).
    const res = preFlightCheck(
      validSpec({ power: { mde: 0.1, n: 400, alpha: 0.05 } }),
      opts({ reachableN: 10_000 }),
    );
    const power = byId(res.checks, "power");
    expect(power.status).toBe("block");
    expect(power.detail).toBe(
      "need N≥788 @ MDE 0.1, reachable 10000, planned 400",
    );
    expect(res.blocked).toBe(true);
  });
});

describe("preFlightCheck — one block per failing check", () => {
  it("blocks on manipulation absent (arms have identical params)", () => {
    const res = preFlightCheck(
      validSpec({
        arms: [
          { name: "calm", role: "baseline", params: { anchorShown: true } },
          { name: "urgent", role: "manipulation", params: { anchorShown: true } },
        ],
      }),
      opts(),
    );
    const mp = byId(res.checks, "manipulation_present");
    expect(mp.status).toBe("block");
    expect(mp.detail).toContain("arms do not differ");
    expect(res.blocked).toBe(true);
  });

  it("blocks on missing comprehension check", () => {
    const res = preFlightCheck(
      validSpec(),
      opts({ hasComprehensionCheck: false }),
    );
    expect(byId(res.checks, "comprehension_gate").status).toBe("block");
    expect(res.blocked).toBe(true);
  });

  it("blocks on a demand-cue phrase in the participant copy", () => {
    const res = preFlightCheck(
      validSpec(),
      opts({
        copyStrings: ["Most people pick the higher price.", "What do you guess?"],
      }),
    );
    const lint = byId(res.checks, "demand_cue_lint");
    expect(lint.status).toBe("block");
    expect(lint.detail).toContain("most people");
    expect(res.blocked).toBe(true);
  });

  it("passes the demand-cue lint when no copy is supplied", () => {
    const res = preFlightCheck(validSpec(), opts({ copyStrings: undefined }));
    const lint = byId(res.checks, "demand_cue_lint");
    expect(lint.status).toBe("pass");
    expect(lint.detail).toContain("no participant copy");
  });

  it("blocks the firewall standalone — primaryOutcome is a pre-trial covariate", () => {
    // priceSensitivity is a template COVARIATE (persona item collected pre-trial),
    // not a trial measure — it can't be the primary outcome. When NO template is
    // passed the spec parses structurally (template envelope skipped), so the
    // firewall row is the one that catches the covariate-as-outcome leakage.
    const res = preFlightCheck(
      validSpec({ primaryOutcome: "priceSensitivity" }),
      opts({ template: { ...GUESS_THE_PRICE_TEMPLATE_V1 } }),
    );
    // With a template, parse rejects the covariate-as-outcome too, so schema_valid
    // also blocks. The covariate is surfaced via that row + the firewall is N/A.
    expect(byId(res.checks, "schema_valid").status).toBe("block");
    expect(byId(res.checks, "schema_valid").detail).toContain("not a measure");
    expect(res.blocked).toBe(true);
  });

  it("blocks the firewall standalone when persona == behavior schema (no template)", () => {
    // A spec whose persona schema == behavior schema leaks pre-trial signal. Pass
    // a matching-id custom template so parse SUCCEEDS structurally and the firewall
    // row is the one under test (the canonical template would reject the ids).
    const sameSchemaTemplate = {
      ...GUESS_THE_PRICE_TEMPLATE_V1,
      behaviorSchemaId: "shared.v1",
      personaSchemaId: "shared.v1",
    };
    const res = preFlightCheck(
      validSpec({ personaSchema: "shared.v1", behaviorSchema: "shared.v1" }),
      opts({ template: sameSchemaTemplate }),
    );
    const fw = byId(res.checks, "firewall_no_leakage");
    expect(byId(res.checks, "schema_valid").status).toBe("pass");
    expect(fw.status).toBe("block");
    expect(fw.detail).toContain("must differ from behavior schema");
    expect(res.blocked).toBe(true);
  });

  it("firewall (no template) blocks a covariate-as-primary-outcome", () => {
    // No template ⇒ parse skips the envelope ⇒ schema_valid PASSES, so the firewall
    // row is the one that must catch priceSensitivity (a pre-trial covariate of the
    // canonical template) being preregistered as the outcome.
    const res = preFlightCheck(
      validSpec({ primaryOutcome: "priceSensitivity" }),
      // template still supplies the covariate list, but its schema/measure envelope
      // is matched by a relaxed copy so PARSE (with this template) still passes.
      opts({
        template: {
          ...GUESS_THE_PRICE_TEMPLATE_V1,
          capabilities: {
            ...GUESS_THE_PRICE_TEMPLATE_V1.capabilities,
            // include the covariate as a "measure" so parse's measure-check passes,
            // leaving the FIREWALL row to reject it as a covariate.
            measures: ["bought", "priceSensitivity"],
          },
        },
      }),
    );
    expect(byId(res.checks, "schema_valid").status).toBe("pass");
    const fw = byId(res.checks, "firewall_no_leakage");
    expect(fw.status).toBe("block");
    expect(fw.detail).toContain("pre-trial covariate");
    expect(res.blocked).toBe(true);
  });

  it("does not throw when the spec is null or a primitive (codex P2)", () => {
    for (const bad of [null, undefined, 42, "nope"]) {
      const res = preFlightCheck(bad as unknown as StudySpec, opts());
      expect(res.blocked).toBe(true);
      expect(byId(res.checks, "schema_valid").status).toBe("block");
      expect(byId(res.checks, "primary_outcome_frozen").detail).toContain(
        "(unset)",
      );
      expect(res.checks.map((c) => c.id)).toHaveLength(8);
    }
  });

  it("does not throw on malformed input — returns a blocked checklist (codex P2)", () => {
    // A spec missing `power` and `arms` would throw if a check dereferenced raw
    // fields; instead every dependent row defers to schema_valid.
    const malformed = { templateId: "guess_the_price.v1" } as unknown as StudySpec;
    const res = preFlightCheck(malformed, opts());
    expect(res.blocked).toBe(true);
    expect(byId(res.checks, "schema_valid").status).toBe("block");
    expect(byId(res.checks, "power").status).toBe("block");
    expect(byId(res.checks, "power").detail).toContain("fix the schema first");
    expect(byId(res.checks, "manipulation_present").status).toBe("block");
    expect(byId(res.checks, "firewall_no_leakage").status).toBe("block");
    // The opts-only checks still report normally.
    expect(byId(res.checks, "comprehension_gate").status).toBe("pass");
    expect(byId(res.checks, "demand_cue_lint").status).toBe("pass");
    // Stable order preserved even on the malformed path.
    expect(res.checks.map((c) => c.id)).toHaveLength(8);
  });

  it("power: imbalanced allocation sizes the smallest arm to perArm (codex P1)", () => {
    // [0.9, 0.1] @ MDE 0.1, alpha 0.05, blockSize 10: perArm 393; the 10% arm is the
    // binding constraint ⇒ requiredN = ceil(393/0.1) = 3930 (rounded to a whole
    // block: already a multiple of 10). reachable 800 (enough for a balanced 788)
    // is NOT enough — the manipulation arm would get only ~80 ⇒ block. Planned
    // n=5000 so the allocation, not the plan, is what binds.
    const res = preFlightCheck(
      validSpec({
        randomization: { blockSize: 10, allocation: [0.9, 0.1] },
        power: { mde: 0.1, n: 5000, alpha: 0.05 },
      }),
      opts({ reachableN: 800 }),
    );
    const power = byId(res.checks, "power");
    expect(power.detail).toBe(
      "need N≥3930 @ MDE 0.1, reachable 800, planned 5000",
    );
    expect(power.status).toBe("block");
  });

  it("power: requiredN rounds up to a whole randomization block (codex P2)", () => {
    // Balanced sizing gives base 786 (perArm 393 × 2). A larger blockSize forces a
    // bigger round-up: blockSize 100 ⇒ ceil(786/100)*100 = 800. A study reachable
    // at 790 (enough for the raw 786) is NOT enough for the realizable full-block
    // total 800 ⇒ block. Planned n=1000 so the block-rounding, not the plan, binds.
    const res = preFlightCheck(
      validSpec({
        randomization: { blockSize: 100, allocation: [0.5, 0.5] },
        power: { mde: 0.1, n: 1000, alpha: 0.05 },
      }),
      opts({ reachableN: 790 }),
    );
    const power = byId(res.checks, "power");
    expect(power.detail).toBe(
      "need N≥800 @ MDE 0.1, reachable 790, planned 1000",
    );
    expect(power.status).toBe("block");
  });

  it("power: conservative p=0.5 sizing ignores arm params (no optimistic inference, codex P1)", () => {
    // A baseline arm declaring a 'p' knob must NOT shrink requiredN — params are
    // unvalidated, so the gate always uses the max-variance p=0.5 (N≥788).
    const res = preFlightCheck(
      validSpec({
        arms: [
          { name: "calm", role: "baseline", params: { p: 0.5, anchorShown: false } },
          { name: "urgent", role: "manipulation", params: { anchorShown: true } },
        ],
      }),
      opts({ reachableN: 787 }),
    );
    const power = byId(res.checks, "power");
    expect(power.detail).toBe(
      "need N≥788 @ MDE 0.1, reachable 787, planned 800",
    );
    expect(power.status).toBe("block");
  });

  it("power: a vanishingly small alpha does not throw — returns a (blocking) row (codex P2)", () => {
    // alpha 1e-16 makes 1 - alpha/2 round to exactly 1 in float; the validator must
    // clamp rather than throw. A tinier alpha only inflates requiredN (conservative).
    const res = preFlightCheck(
      validSpec({ power: { mde: 0.1, n: 800, alpha: 1e-16 } }),
      opts({ reachableN: 1000 }),
    );
    const power = byId(res.checks, "power");
    expect(power.status).toBe("block"); // huge critical value ⇒ requiredN ≫ 1000
    expect(power.detail).toContain("need N≥");
    // Sanity: requiredN is far above the equal-split α=0.05 baseline (788).
    const need = Number(/need N≥(\d+)/.exec(power.detail)?.[1]);
    expect(need).toBeGreaterThan(788);
  });

  it("power: an infeasible MDE ≥ 1 is blocked, not sized against (codex P2)", () => {
    // mde 2 is impossible for a binary risk difference; without the guard the
    // formula would require ~1 participant/arm and pass. Must block.
    const res = preFlightCheck(
      validSpec({ power: { mde: 2, n: 800, alpha: 0.05 } }),
      opts({ reachableN: 1000 }),
    );
    const power = byId(res.checks, "power");
    expect(power.status).toBe("block");
    expect(power.detail).toContain("infeasible");
    expect(res.blocked).toBe(true);
  });

  it("blocks on an off-schema spec (schema_valid carries the parse issues)", () => {
    // An empty arms array is structurally invalid (parse rejects min(1)).
    const res = preFlightCheck(
      validSpec({ arms: [] }),
      opts(),
    );
    const sv = byId(res.checks, "schema_valid");
    expect(sv.status).toBe("block");
    expect(sv.detail).toContain("invalid spec:");
    // Dependent rows defer to schema_valid rather than throwing.
    expect(byId(res.checks, "randomization").status).toBe("block");
    expect(res.blocked).toBe(true);
  });

  it("surfaces randomization as a pass row on a valid spec", () => {
    const res = preFlightCheck(validSpec(), opts());
    const r = byId(res.checks, "randomization");
    expect(r.status).toBe("pass");
    expect(r.detail).toContain("block size 4");
    expect(r.detail).toContain("0.5, 0.5");
  });

  it("surfaces primary_outcome_frozen as a pass row referencing the measure", () => {
    const res = preFlightCheck(validSpec(), opts());
    const po = byId(res.checks, "primary_outcome_frozen");
    expect(po.status).toBe("pass");
    expect(po.detail).toContain('"bought"');
  });
});
