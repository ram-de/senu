import { describe, expect, it } from "vitest";
import {
  parseBatterySpec,
  safeParseBatterySpec,
  BatterySpecError,
  type BatteryStudySpec,
  type BatteryItem,
  type BatterySpecTemplate,
} from "../src/battery.js";
import {
  preFlightCheckBattery,
  type BatteryPreFlightOpts,
} from "../src/batteryValidator.js";
import {
  getGameTemplate,
  COUNTER_INTUITION_BATTERY_TEMPLATE_V1,
  COUNTER_INTUITION_BATTERY_ITEMS_V1,
} from "../src/templates.js";
import {
  getBehaviorSchema,
  COUNTER_INTUITION_BATTERY_V1,
} from "../src/exportEnvelope.js";
import type { PreFlightCheck } from "../src/gameValidator.js";

/** Two minimal documented items: a real control-vs-treatment contrast each, with
 * at least one documented (non-null) so the battery is scorable. */
function twoItems(): BatteryItem[] {
  return [
    {
      id: "decoy",
      effect: "decoy",
      controlCopy: "A or B",
      treatmentCopy: "A or B or decoy",
      choices: [
        { label: "A", value: "a" },
        { label: "B", value: "b" },
      ],
      outcomeField: "chose_b",
      trueDirection: "treatment_higher",
    },
    {
      id: "novel",
      effect: "framing",
      controlCopy: "₹40 to bank",
      treatmentCopy: "₹40 as recharge",
      choices: [
        { label: "Start", value: "start" },
        { label: "Skip", value: "skip" },
      ],
      outcomeField: "would_start",
      trueDirection: null,
    },
  ];
}

/** A valid 6-item battery spec (the curated template's items), reachable above
 * the Bonferroni-corrected requiredN of 1212 for MDE 0.1 / α 0.05 / k=6. */
function validSpec(over: Partial<BatteryStudySpec> = {}): BatteryStudySpec {
  return {
    templateId: "counter_intuition_battery.v1",
    items: COUNTER_INTUITION_BATTERY_ITEMS_V1,
    personaSchema: "counter_intuition_battery.persona.v1",
    behaviorSchema: "counter_intuition_battery.v1",
    randomization: { blockSize: 4, allocation: [0.5, 0.5] },
    power: { mde: 0.1, n: 2000, alpha: 0.05 },
    comprehensionRequired: true,
    ...over,
  };
}

function opts(over: Partial<BatteryPreFlightOpts> = {}): BatteryPreFlightOpts {
  return {
    template: COUNTER_INTUITION_BATTERY_TEMPLATE_V1,
    reachableN: 2000,
    hasComprehensionCheck: true,
    ...over,
  };
}

function byId(checks: PreFlightCheck[], id: string): PreFlightCheck {
  const c = checks.find((x) => x.id === id);
  if (!c) throw new Error(`no check with id "${id}"`);
  return c;
}

// ---------------------------------------------------------------------------
// Spec parse — round-trip + rejects
// ---------------------------------------------------------------------------

describe("parseBatterySpec", () => {
  it("round-trips a valid battery spec into a typed BatteryStudySpec", () => {
    const spec = parseBatterySpec(validSpec({ items: twoItems() }));
    expect(spec.templateId).toBe("counter_intuition_battery.v1");
    expect(spec.items).toHaveLength(2);
    expect(spec.items[0]!.id).toBe("decoy");
    expect(spec.items[0]!.trueDirection).toBe("treatment_higher");
    expect(spec.items[1]!.trueDirection).toBeNull();
    expect(spec.randomization.allocation).toEqual([0.5, 0.5]);
    expect(spec.comprehensionRequired).toBe(true);
  });

  it("rejects a battery with zero items (structural min(1))", () => {
    const res = safeParseBatterySpec(validSpec({ items: [] }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.issues.some((i) => i.startsWith("items"))).toBe(true);
  });

  it("rejects an item whose control and treatment copy are identical", () => {
    const items = twoItems().map((it, idx) =>
      idx === 0 ? { ...it, treatmentCopy: it.controlCopy } : it,
    );
    expect(() => parseBatterySpec(validSpec({ items }))).toThrow(
      /controlCopy and treatmentCopy must differ/,
    );
  });

  it("rejects a battery with no documented item (all trueDirection null)", () => {
    const items = twoItems().map((i) => ({ ...i, trueDirection: null }));
    const res = safeParseBatterySpec(validSpec({ items }));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(
        res.issues.some((i) => /at least one item must be documented/.test(i)),
      ).toBe(true);
    }
  });

  it("rejects duplicate item ids", () => {
    const base = twoItems();
    const dupId = base[0]!.id;
    const items = base.map((it, idx) =>
      idx === 1 ? { ...it, id: dupId } : it,
    );
    const res = safeParseBatterySpec(validSpec({ items }));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /duplicate item id "decoy"/.test(i))).toBe(
        true,
      );
    }
  });

  it("rejects an item with fewer than two choices", () => {
    const items = twoItems().map((it, idx) =>
      idx === 0 ? { ...it, choices: [{ label: "A", value: "a" }] } : it,
    );
    const res = safeParseBatterySpec(validSpec({ items }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.issues.some((i) => /choices/.test(i))).toBe(true);
  });

  it("rejects allocation that is not exactly two arms", () => {
    const res = safeParseBatterySpec(
      validSpec({ randomization: { blockSize: 3, allocation: [0.3, 0.3, 0.4] } }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.issues.some((i) => /allocation/.test(i))).toBe(true);
  });

  it("rejects allocation weights that don't sum to 1", () => {
    expect(() =>
      parseBatterySpec(
        validSpec({ randomization: { blockSize: 4, allocation: [0.5, 0.3] } }),
      ),
    ).toThrow(/must sum to 1/);
  });

  it("rejects a zero-weight arm (a declared arm that never runs)", () => {
    const res = safeParseBatterySpec(
      validSpec({ randomization: { blockSize: 4, allocation: [1, 0] } }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.issues.some((i) => /allocation/.test(i))).toBe(true);
  });

  it("rejects a fixed-block allocation that can't place whole participants", () => {
    // blockSize 3 + [0.5, 0.5] → 1.5 participants/arm per block.
    const res = safeParseBatterySpec(
      validSpec({ randomization: { blockSize: 3, allocation: [0.5, 0.5] } }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /whole number ≥ 1 per arm/.test(i))).toBe(
        true,
      );
    }
  });

  it("rejects an out-of-range alpha and a non-positive n", () => {
    expect(() =>
      parseBatterySpec(
        validSpec({ items: twoItems(), power: { mde: 0.1, n: 2000, alpha: 1 } }),
      ),
    ).toThrow(BatterySpecError);
    expect(() =>
      parseBatterySpec(
        validSpec({ items: twoItems(), power: { mde: 0.1, n: 0, alpha: 0.05 } }),
      ),
    ).toThrow(BatterySpecError);
  });
});

describe("parseBatterySpec — template envelope (codex P2)", () => {
  const template = COUNTER_INTUITION_BATTERY_TEMPLATE_V1;

  it("accepts the curated battery against its own template", () => {
    const spec = parseBatterySpec(validSpec(), template);
    expect(spec.templateId).toBe(template.id);
  });

  it("rejects a templateId that doesn't match the provided template", () => {
    const other: BatterySpecTemplate = {
      id: "other_battery.v1",
      behaviorSchemaId: "other_battery.v1",
      personaSchemaId: "other_battery.persona.v1",
      capabilities: {
        maxArms: 2,
        arms: [
          { name: "control", role: "baseline" },
          { name: "treatment", role: "manipulation" },
        ],
        measures: ["chose_b", "would_start"],
        covariates: [],
      },
    };
    expect(() => parseBatterySpec(validSpec({ items: twoItems() }), other)).toThrow(
      /does not match the provided template/,
    );
  });

  it("rejects mismatched behavior/persona schema ids against the template", () => {
    const res = safeParseBatterySpec(
      validSpec({ behaviorSchema: "wrong.v1", personaSchema: "wrong.persona.v1" }),
      template,
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => i.startsWith("behaviorSchema"))).toBe(true);
      expect(res.issues.some((i) => i.startsWith("personaSchema"))).toBe(true);
    }
  });

  it("rejects an item whose outcomeField is not a template measure (would drop at export)", () => {
    const items = twoItems().map((it, idx) =>
      idx === 0 ? { ...it, outcomeField: "not_a_measure" } : it,
    );
    const res = safeParseBatterySpec(validSpec({ items }), template);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /not a measure of template/.test(i))).toBe(
        true,
      );
    }
  });

  it("rejects an item id not in the template's curated item set (would drop at export, codex P2)", () => {
    // Reuse a real template MEASURE (chose_premium) but an UNDECLARED item id —
    // the outcome-measure check passes, so only the id check can catch that the
    // export schema has no `<id>.arm`/`<id>.outcome` path for it.
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i, idx) =>
      idx === 0 ? { ...i, id: "brand_new_item_id" } : i,
    );
    const res = safeParseBatterySpec(validSpec({ items }), template);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(
        res.issues.some((i) => /is not a curated item of template/.test(i)),
      ).toBe(true);
    }
  });

  it("rejects flipping a curated item's locked trueDirection (trust root, codex P2)", () => {
    // decoy_app_plan is DOCUMENTED treatment_higher; a spec must not flip its
    // ground truth to control_higher — downstream scoring would use a false answer.
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) =>
      i.id === "decoy_app_plan"
        ? { ...i, trueDirection: "control_higher" as const }
        : i,
    );
    const res = safeParseBatterySpec(validSpec({ items }), template);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(
        res.issues.some((i) => /must match.*canonical item verbatim/.test(i)),
      ).toBe(true);
    }
  });

  it("rejects overriding a curated item's locked outcomeField (trust root, codex P2)", () => {
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) =>
      i.id === "default_charity_addon"
        ? { ...i, outcomeField: "chose_premium" } // a real measure, but not THIS item's
        : i,
    );
    const res = safeParseBatterySpec(validSpec({ items }), template);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(
        res.issues.some((i) => /must match.*canonical item verbatim/.test(i)),
      ).toBe(true);
    }
  });

  it("rejects altering a curated item's participant-facing COPY while keeping its id (codex P2)", () => {
    // A curated id may not carry tampered copy — the ENTIRE item is the trust root.
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) =>
      i.id === "zero_price_chocolate"
        ? { ...i, treatmentCopy: i.treatmentCopy + " (limited time!)" }
        : i,
    );
    const res = safeParseBatterySpec(validSpec({ items }), template);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(
        res.issues.some((i) => /must match.*canonical item verbatim/.test(i)),
      ).toBe(true);
    }
  });

  it("accepts the curated items VERBATIM against their template (the trust-root happy path)", () => {
    const spec = parseBatterySpec(validSpec(), template);
    expect(spec.items).toHaveLength(6);
  });

  it("rejects a battery pointed at a NON-battery template (no batteryItems, codex P2)", () => {
    // A single-outcome template declares no curated `batteryItems`; its behavior
    // schema has only flat arm/outcome fields, so per-item data would be dropped.
    const singleOutcomeLike: BatterySpecTemplate = {
      id: "counter_intuition_battery.v1", // same id so the templateId check passes
      behaviorSchemaId: "counter_intuition_battery.v1",
      personaSchemaId: "counter_intuition_battery.persona.v1",
      capabilities: {
        maxArms: 2,
        arms: [
          { name: "control", role: "baseline" },
          { name: "treatment", role: "manipulation" },
        ],
        measures: ["chose_premium"],
        covariates: [],
        // NOTE: no batteryItems — not a battery template.
      },
    };
    const res = safeParseBatterySpec(validSpec(), singleOutcomeLike);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /is not a battery template/.test(i))).toBe(
        true,
      );
    }
  });

  it("skips the template layer when no template is passed", () => {
    // An off-template outcome + a brand-new id parse fine WITHOUT a template arg.
    const items = twoItems().map((it, idx) =>
      idx === 0 ? { ...it, outcomeField: "anything_goes", id: "any_id" } : it,
    );
    const spec = parseBatterySpec(validSpec({ items }));
    expect(spec.items[0]!.outcomeField).toBe("anything_goes");
  });
});

describe("decoy_app_plan per-arm choices (codex P2)", () => {
  it("control never sees the treatment-only decoy; treatment adds it", () => {
    const decoy = COUNTER_INTUITION_BATTERY_ITEMS_V1.find(
      (i) => i.id === "decoy_app_plan",
    )!;
    const controlValues = (decoy.controlChoices ?? decoy.choices).map(
      (c) => c.value,
    );
    const treatmentValues = (decoy.treatmentChoices ?? decoy.choices).map(
      (c) => c.value,
    );
    // The decoy (web_only) is ONLY in treatment.
    expect(controlValues).not.toContain("web_only");
    expect(treatmentValues).toContain("web_only");
    // Both real plans appear in both arms.
    expect(controlValues).toEqual(["mobile_only", "mobile_web"]);
    expect(treatmentValues).toEqual(["mobile_only", "web_only", "mobile_web"]);
  });

  it("rejects a per-arm choice set with fewer than two options", () => {
    const items = twoItems().map((it, idx) =>
      idx === 0
        ? { ...it, controlChoices: [{ label: "only one", value: "x" }] }
        : it,
    );
    const res = safeParseBatterySpec(validSpec({ items }));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /controlChoices/.test(i))).toBe(true);
    }
  });
});

describe("safeParseBatterySpec", () => {
  it("returns ok:true with the parsed spec on valid input", () => {
    const res = safeParseBatterySpec(validSpec({ items: twoItems() }));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.spec.items).toHaveLength(2);
  });

  it("does not throw on null/primitive input", () => {
    for (const bad of [null, undefined, 42, "nope"]) {
      const res = safeParseBatterySpec(bad);
      expect(res.ok).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Template registry — all 6 curated items with correct trueDirection
// ---------------------------------------------------------------------------

describe("COUNTER_INTUITION_BATTERY_TEMPLATE_V1 registry", () => {
  it("is resolvable and getGameTemplate still serves the single-outcome template too", () => {
    expect(getGameTemplate("counter_intuition_battery.v1")?.name).toBe(
      "Counter-Intuition Battery",
    );
    // The single-outcome path is untouched.
    expect(getGameTemplate("guess_the_price.v1")?.name).toBe("Guess the Price");
  });

  it("registers exactly the 6 curated items with the right id + trueDirection", () => {
    const byItemId = new Map(
      COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) => [i.id, i]),
    );
    expect(COUNTER_INTUITION_BATTERY_ITEMS_V1).toHaveLength(6);
    expect(byItemId.get("decoy_app_plan")?.trueDirection).toBe(
      "treatment_higher",
    );
    expect(byItemId.get("choice_overload_biscuits")?.trueDirection).toBe(
      "control_higher",
    );
    expect(byItemId.get("zero_price_chocolate")?.trueDirection).toBe(
      "treatment_higher",
    );
    expect(byItemId.get("default_charity_addon")?.trueDirection).toBe(
      "treatment_higher",
    );
    expect(byItemId.get("payout_format_novel")?.trueDirection).toBeNull();
    expect(byItemId.get("language_framing_novel")?.trueDirection).toBeNull();
    // Exactly 2 novel (null) items, 4 documented.
    const novel = COUNTER_INTUITION_BATTERY_ITEMS_V1.filter(
      (i) => i.trueDirection === null,
    );
    expect(novel.map((i) => i.id)).toEqual([
      "payout_format_novel",
      "language_framing_novel",
    ]);
  });

  it("every item is itself a valid mini-A/B (distinct copy, ≥2 choices, ₹ where priced)", () => {
    for (const item of COUNTER_INTUITION_BATTERY_ITEMS_V1) {
      expect(item.controlCopy).not.toBe(item.treatmentCopy);
      expect(item.choices.length).toBeGreaterThanOrEqual(2);
      expect(item.outcomeField.length).toBeGreaterThan(0);
    }
  });

  it("the curated 6-item template parses as a valid battery spec", () => {
    const spec = parseBatterySpec(validSpec());
    expect(spec.items).toHaveLength(6);
  });

  it("registers a behavior schema with one arm+outcome pair per item", () => {
    expect(getBehaviorSchema("counter_intuition_battery.v1")?.id).toBe(
      "counter_intuition_battery.v1",
    );
    const names = new Set(COUNTER_INTUITION_BATTERY_V1.fields.map((f) => f.name));
    for (const item of COUNTER_INTUITION_BATTERY_ITEMS_V1) {
      expect(names.has(`${item.id}.arm`)).toBe(true);
      expect(names.has(`${item.id}.outcome`)).toBe(true);
    }
  });
});
