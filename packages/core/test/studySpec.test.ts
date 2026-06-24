import { describe, expect, it } from "vitest";
import {
  parseStudySpec,
  safeParseStudySpec,
  StudySpecError,
  type StudySpec,
  type StudySpecTemplate,
} from "../src/studySpec.js";
import { GUESS_THE_PRICE_TEMPLATE_V1 } from "../src/templates.js";

/** A valid two-arm Guess-the-Price spec (calm baseline / urgent manipulation, §11). */
function validSpec(over: Partial<StudySpec> = {}): unknown {
  return {
    templateId: "guess_the_price.v1",
    arms: [
      { name: "calm", role: "baseline", params: { anchorShown: false } },
      { name: "urgent", role: "manipulation", params: { anchorShown: true } },
    ],
    personaSchema: "guess_the_price.persona.v1",
    behaviorSchema: "guess_the_price.v1",
    randomization: { blockSize: 4, allocation: [0.5, 0.5] },
    power: { mde: 0.1, n: 400, alpha: 0.05 },
    primaryOutcome: "bought",
    ...over,
  };
}

describe("parseStudySpec", () => {
  it("round-trips a valid role-named spec into a typed StudySpec", () => {
    const spec = parseStudySpec(validSpec());
    expect(spec.templateId).toBe("guess_the_price.v1");
    expect(spec.arms.map((a) => a.role)).toEqual(["baseline", "manipulation"]);
    expect(spec.arms[0].name).toBe("calm");
    expect(spec.arms[1].name).toBe("urgent");
    expect(spec.randomization.allocation).toEqual([0.5, 0.5]);
    expect(spec.power).toEqual({ mde: 0.1, n: 400, alpha: 0.05 });
    expect(spec.primaryOutcome).toBe("bought");
  });

  it("defaults a missing arm.params to {} (params is optional structurally)", () => {
    const spec = parseStudySpec(
      validSpec({
        arms: [
          { name: "calm", role: "baseline" } as never,
          { name: "urgent", role: "manipulation" } as never,
        ],
      }),
    );
    expect(spec.arms[0].params).toEqual({});
  });

  it("rejects a spec with no baseline arm (all manipulation — no contrast, §11)", () => {
    expect(() =>
      parseStudySpec(
        validSpec({
          arms: [
            { name: "urgent", role: "manipulation", params: {} },
            { name: "urgent2", role: "manipulation", params: {} },
          ],
        }),
      ),
    ).toThrow(/role 'baseline'/);
  });

  it("rejects a spec with no manipulation arm (all baseline — nothing to measure)", () => {
    const res = safeParseStudySpec(
      validSpec({
        arms: [
          { name: "calm", role: "baseline", params: {} },
          { name: "calm2", role: "baseline", params: {} },
        ],
      }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /role 'manipulation'/.test(i))).toBe(true);
    }
  });

  it("rejects an unknown arm role (off the baseline|manipulation enum)", () => {
    expect(() =>
      parseStudySpec(
        validSpec({
          arms: [
            { name: "calm", role: "baseline", params: {} },
            { name: "spicy", role: "treatment" as never, params: {} },
          ],
        }),
      ),
    ).toThrow(StudySpecError);
  });

  it("rejects allocation whose length doesn't match the arm count", () => {
    expect(() =>
      parseStudySpec(validSpec({ randomization: { blockSize: 4, allocation: [1] } })),
    ).toThrow(/length \(1\) must equal arm count \(2\)/);
  });

  it("rejects a zero-weight arm — a declared arm that never runs (codex P2)", () => {
    // [1, 0] satisfies the role floor structurally but randomizes nobody into
    // the manipulation arm; a strictly-positive weight is required.
    const res = safeParseStudySpec(
      validSpec({ randomization: { blockSize: 4, allocation: [1, 0] } }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /allocation/.test(i))).toBe(true);
    }
  });

  it("rejects a large-block allocation whose rounded counts don't total blockSize (codex P3)", () => {
    // A near-equal split whose per-arm products imply blockSize+1 assignments —
    // an over-filled block the randomizer can't realize. Whichever rule fires
    // (per-arm-integral or rounded-sum), the impossible spec must be rejected.
    const res = safeParseStudySpec(
      validSpec({
        randomization: {
          blockSize: 2_000_000_000,
          allocation: [0.5, 0.5000000005],
        },
      }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /allocation/.test(i))).toBe(true);
    }
  });

  it("rejects a clean large-block allocation whose rounded counts over-fill the block (codex P3)", () => {
    // Each product is an EXACT integer (no per-arm fractional remainder) yet the
    // counts total blockSize+1 — only the rounded-sum check can catch this. With
    // blockSize 4: counts [2, 3] (from [0.5, 0.75]) sum to 5 ≠ 4. (The sum-to-1
    // check fires too, but the rounded-sum invariant is the one under test.)
    const res = safeParseStudySpec(
      validSpec({ randomization: { blockSize: 4, allocation: [0.5, 0.75] } }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /allocation/.test(i))).toBe(true);
    }
  });

  it("rejects allocation weights that don't sum to 1", () => {
    expect(() =>
      parseStudySpec(
        validSpec({ randomization: { blockSize: 4, allocation: [0.5, 0.3] } }),
      ),
    ).toThrow(/must sum to 1/);
  });

  it("accepts allocation that sums to 1 within float tolerance", () => {
    // 0.1+0.1+0.8 != 1 exactly in float — must not be rejected by a naive equality.
    // blockSize 10 keeps every blockSize*weight whole (1, 1, 8).
    const spec = parseStudySpec(
      validSpec({
        arms: [
          { name: "calm", role: "baseline", params: {} },
          { name: "urgent", role: "manipulation", params: {} },
          { name: "urgent2", role: "manipulation", params: {} },
        ],
        randomization: { blockSize: 10, allocation: [0.1, 0.1, 0.8] },
      }),
    );
    expect(spec.arms).toHaveLength(3);
  });

  it("rejects a fixed-block allocation that can't place whole participants (codex P2)", () => {
    // blockSize 3 + [0.5, 0.5] → 1.5 participants/arm per block — impossible.
    const res = safeParseStudySpec(
      validSpec({ randomization: { blockSize: 3, allocation: [0.5, 0.5] } }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /whole number ≥ 1 per arm/.test(i))).toBe(
        true,
      );
    }
  });

  it("rejects missing required fields with field-scoped issues", () => {
    const res = safeParseStudySpec({ templateId: "guess_the_price.v1" });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.length).toBeGreaterThan(0);
      expect(res.issues.some((i) => i.startsWith("arms"))).toBe(true);
    }
  });

  it("rejects an out-of-range alpha (must be a strict 0<alpha<1 probability)", () => {
    expect(() =>
      parseStudySpec(validSpec({ power: { mde: 0.1, n: 400, alpha: 1 } })),
    ).toThrow(StudySpecError);
  });

  it("rejects a non-positive sample size and non-integer blockSize", () => {
    expect(() =>
      parseStudySpec(validSpec({ power: { mde: 0.1, n: 0, alpha: 0.05 } })),
    ).toThrow(StudySpecError);
    expect(() =>
      parseStudySpec(
        validSpec({ randomization: { blockSize: 1.5, allocation: [0.5, 0.5] } }),
      ),
    ).toThrow(StudySpecError);
  });

  it("collects every design-rule violation at once (no-baseline + bad allocation sum)", () => {
    const res = safeParseStudySpec(
      validSpec({
        arms: [
          { name: "urgent", role: "manipulation", params: {} },
          { name: "urgent2", role: "manipulation", params: {} },
        ],
        randomization: { blockSize: 4, allocation: [0.4, 0.4] },
      }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /role 'baseline'/.test(i))).toBe(true);
      expect(res.issues.some((i) => /must sum to 1/.test(i))).toBe(true);
    }
  });
});

describe("parseStudySpec — template envelope (codex P2)", () => {
  const template = GUESS_THE_PRICE_TEMPLATE_V1;

  it("accepts a spec that fits the Guess the Price template", () => {
    const spec = parseStudySpec(validSpec(), template);
    expect(spec.templateId).toBe(template.id);
  });

  it("rejects more arms than the template's maxArms (would lose arm data)", () => {
    const res = safeParseStudySpec(
      validSpec({
        arms: [
          { name: "calm", role: "baseline", params: {} },
          { name: "urgent", role: "manipulation", params: {} },
          { name: "urgent2", role: "manipulation", params: {} },
        ],
        randomization: { blockSize: 10, allocation: [0.4, 0.3, 0.3] },
      }),
      template,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.issues.some((i) => /maxArms/.test(i))).toBe(true);
  });

  it("rejects a primaryOutcome the template can't measure", () => {
    expect(() =>
      parseStudySpec(validSpec({ primaryOutcome: "clicked" }), template),
    ).toThrow(/not a measure of template/);
  });

  it("rejects a covariate preregistered as the primary outcome (codex P2)", () => {
    // `priceSensitivity` is a pre-trial covariate, not a trial outcome.
    expect(() =>
      parseStudySpec(
        validSpec({ primaryOutcome: "priceSensitivity" }),
        template,
      ),
    ).toThrow(/not a measure of template/);
  });

  it("rejects arm names not in the template's allow-list (would drop at export, codex P2)", () => {
    const res = safeParseStudySpec(
      validSpec({
        arms: [
          { name: "control", role: "baseline", params: {} },
          { name: "treatment", role: "manipulation", params: {} },
        ],
      }),
      template,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /"control"/.test(i))).toBe(true);
      expect(res.issues.some((i) => /"treatment"/.test(i))).toBe(true);
    }
  });

  it("rejects a swapped name↔role binding (would invert the contrast, codex P2)", () => {
    // calm IS baseline + urgent IS manipulation; swapping roles inverts the
    // preregistered contrast while exporting apparently-valid arm labels.
    const res = safeParseStudySpec(
      validSpec({
        arms: [
          { name: "calm", role: "manipulation", params: {} },
          { name: "urgent", role: "baseline", params: {} },
        ],
      }),
      template,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(
        res.issues.some((i) => /must have role 'baseline'/.test(i)),
      ).toBe(true);
      expect(
        res.issues.some((i) => /must have role 'manipulation'/.test(i)),
      ).toBe(true);
    }
  });

  it("rejects an allocation weight that rounds an arm to zero participants (codex P2)", () => {
    // 1e-10 * blockSize rounds to 0 — a declared arm that never runs, even though
    // the weight is strictly positive and the other rounds to a whole number.
    const res = safeParseStudySpec(
      validSpec({
        randomization: { blockSize: 4, allocation: [0.9999999999, 1e-10] },
      }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /whole number ≥ 1 per arm/.test(i))).toBe(
        true,
      );
    }
  });

  it("rejects duplicate arm names", () => {
    const res = safeParseStudySpec(
      validSpec({
        arms: [
          { name: "calm", role: "baseline", params: {} },
          { name: "calm", role: "manipulation", params: {} },
        ],
      }),
      template,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /duplicate arm name "calm"/.test(i))).toBe(
        true,
      );
    }
  });

  it("rejects mismatched behavior/persona schema ids", () => {
    const res = safeParseStudySpec(
      validSpec({ behaviorSchema: "wrong.v1", personaSchema: "wrong.persona.v1" }),
      template,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => i.startsWith("behaviorSchema"))).toBe(true);
      expect(res.issues.some((i) => i.startsWith("personaSchema"))).toBe(true);
    }
  });

  it("rejects a template arg that doesn't match the spec's templateId", () => {
    const other: StudySpecTemplate = {
      id: "spin_the_wheel.v1",
      behaviorSchemaId: "spin_the_wheel.v1",
      personaSchemaId: "spin_the_wheel.persona.v1",
      capabilities: {
        maxArms: 3,
        arms: [
          { name: "calm", role: "baseline" },
          { name: "urgent", role: "manipulation" },
        ],
        measures: ["clicked"],
        covariates: [],
      },
    };
    expect(() => parseStudySpec(validSpec(), other)).toThrow(
      /does not match the provided template/,
    );
  });

  it("skips the template layer entirely when no template is passed", () => {
    // 3 arms + an off-template outcome parse fine WITHOUT a template arg.
    const spec = parseStudySpec(
      validSpec({
        arms: [
          { name: "calm", role: "baseline", params: {} },
          { name: "urgent", role: "manipulation", params: {} },
          { name: "urgent2", role: "manipulation", params: {} },
        ],
        randomization: { blockSize: 10, allocation: [0.4, 0.3, 0.3] },
        primaryOutcome: "clicked",
      }),
    );
    expect(spec.arms).toHaveLength(3);
  });
});

describe("safeParseStudySpec", () => {
  it("returns ok:true with the parsed spec on valid input", () => {
    const res = safeParseStudySpec(validSpec());
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.spec.templateId).toBe("guess_the_price.v1");
  });
});
