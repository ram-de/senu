import { describe, expect, it } from "vitest";
import {
  getGameTemplate,
  GUESS_THE_PRICE_TEMPLATE_V1,
  BEAT_THE_CLOCK_TEMPLATE_V1,
  BEAT_THE_CLOCK_DEALS_V1,
  type GameTemplate,
} from "../src/templates.js";
import {
  getBehaviorSchema,
  sanitizeBehavior,
  GUESS_THE_PRICE_V1 as GUESS_THE_PRICE_BEHAVIOR,
} from "../src/exportEnvelope.js";

describe("getGameTemplate", () => {
  it("resolves the registered Guess the Price template", () => {
    const t = getGameTemplate("guess_the_price.v1");
    expect(t?.id).toBe("guess_the_price.v1");
    expect(t?.name).toBe("Guess the Price");
    expect(t?.metric).toBe("conversion");
    expect(t?.capabilities.maxArms).toBe(2);
    // `measures` carries only the TRIAL outcome; persona items are covariates.
    expect(t?.capabilities.measures).toEqual(["bought"]);
    expect(t?.capabilities.covariates).toContain("priceSensitivity");
    expect(t?.capabilities.measures).not.toContain("priceSensitivity");
    // The role-named arm binding (§11) matches the export schema's `arm` values.
    expect(t?.capabilities.arms).toEqual([
      { name: "calm", role: "baseline" },
      { name: "urgent", role: "manipulation" },
    ]);
  });

  it("returns undefined on an unknown template id", () => {
    expect(getGameTemplate("does_not_exist.v1")).toBeUndefined();
  });

  it("points at registered behavior + persona schema ids", () => {
    const t = GUESS_THE_PRICE_TEMPLATE_V1;
    expect(t.behaviorSchemaId).toBe("guess_the_price.v1");
    expect(t.personaSchemaId).toBe("guess_the_price.persona.v1");
    // The behavior schema id the template names is actually registered.
    expect(getBehaviorSchema(t.behaviorSchemaId)?.id).toBe("guess_the_price.v1");
  });

  it("supports a custom registry (future DB-backed templates)", () => {
    const custom: GameTemplate = {
      id: "spin_the_wheel.v1",
      name: "Spin the Wheel",
      metric: "ctr",
      behaviorSchemaId: "spin_the_wheel.v1",
      personaSchemaId: "spin_the_wheel.persona.v1",
      capabilities: {
        maxArms: 3,
        arms: [
          { name: "a", role: "baseline" },
          { name: "b", role: "manipulation" },
          { name: "c", role: "manipulation" },
        ],
        measures: ["clicked"],
        covariates: [],
      },
    };
    const registry = new Map([[custom.id, custom]]);
    expect(getGameTemplate(custom.id, registry)?.name).toBe("Spin the Wheel");
    // The default-registry template is NOT in the custom registry.
    expect(getGameTemplate("guess_the_price.v1", registry)).toBeUndefined();
  });
});

describe("beat_the_clock.v1 template", () => {
  it("resolves the registered Beat the Clock template", () => {
    const t = getGameTemplate("beat_the_clock.v1");
    expect(t?.id).toBe("beat_the_clock.v1");
    expect(t?.name).toBe("Beat the Clock");
    expect(t?.metric).toBe("conversion");
    expect(t?.capabilities.maxArms).toBe(2);
    // The selectable PRIMARY outcomes (Experiment 2): the continuous primary
    // `earnedPaise` and the legacy `converted`. `earnedAboveBar` is the continuous
    // primary's binary SIGN-COMPANION (an exported field + the binaryOutcomeField), NOT
    // a selectable primary — so it is deliberately absent from `measures` (codex P2).
    // Persona items are covariates, never measures.
    expect(t?.capabilities.measures).toEqual(["earnedPaise", "converted"]);
    expect(t?.capabilities.measures).not.toContain("earnedAboveBar");
    expect(t?.capabilities.covariates).toContain("budgetPressure");
    expect(t?.capabilities.measures).not.toContain("budgetPressure");
    // The role-named arm binding (§11): control IS baseline, treatment IS manipulation.
    expect(t?.capabilities.arms).toEqual([
      { name: "control", role: "baseline" },
      { name: "treatment", role: "manipulation" },
    ]);
  });

  it("carries the curated deal pool as the template trust root", () => {
    const t = BEAT_THE_CLOCK_TEMPLATE_V1;
    expect(t.capabilities.beatTheClockDeals).toBe(BEAT_THE_CLOCK_DEALS_V1);
    expect(BEAT_THE_CLOCK_DEALS_V1.length).toBeGreaterThanOrEqual(2);
    // Deal ids are unique.
    const ids = BEAT_THE_CLOCK_DEALS_V1.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Every deal has integral paise value (>=0) and a positive time cost.
    for (const d of BEAT_THE_CLOCK_DEALS_V1) {
      expect(Number.isInteger(d.valuePaise)).toBe(true);
      expect(d.valuePaise).toBeGreaterThanOrEqual(0);
      expect(d.timeCostS).toBeGreaterThan(0);
      expect(d.name.en.length).toBeGreaterThan(0);
    }
  });

  it("points at (not-yet-registered, #112+) behavior + persona schema ids", () => {
    const t = BEAT_THE_CLOCK_TEMPLATE_V1;
    expect(t.behaviorSchemaId).toBe("beat_the_clock.v1");
    expect(t.personaSchemaId).toBe("beat_the_clock.persona.v1");
  });

  it("is in the default registry alongside the others", () => {
    expect(getGameTemplate("beat_the_clock.v1")?.name).toBe("Beat the Clock");
    expect(getGameTemplate("guess_the_price.v1")?.name).toBe("Guess the Price");
  });
});

describe("guess_the_price.v1 behavior schema", () => {
  it("is retrievable from the behavior-schema registry", () => {
    expect(getBehaviorSchema("guess_the_price.v1")?.id).toBe(
      "guess_the_price.v1",
    );
  });

  it("sanitizes a persona + outcome + arm payload, excluding free text", () => {
    const b = sanitizeBehavior(
      {
        persona: {
          price_sensitivity: "high",
          category_familiarity: "familiar",
          bid_direction: "under",
        },
        bought: true,
        arm: "urgent",
        reason: "my friend Priya said it was a steal at that price",
      },
      GUESS_THE_PRICE_BEHAVIOR,
    );
    expect(b.schema).toBe("guess_the_price.v1");
    expect(b.values).toEqual({
      priceSensitivity: "high",
      categoryFamiliarity: "familiar",
      bidDirection: "under",
      bought: true,
      arm: "urgent",
    });
    // Free text is EXCLUDED and recorded as a redaction (never the content).
    expect(b.values).not.toHaveProperty("reasonText");
    expect(b.redactions).toContainEqual({
      field: "reasonText",
      reason: "free_text_excluded",
    });
    expect(JSON.stringify(b)).not.toContain("Priya");
  });

  it("drops an off-allowlist arm value (only calm|urgent are exportable)", () => {
    const b = sanitizeBehavior(
      { bought: false, arm: "sneaky_third_arm" },
      GUESS_THE_PRICE_BEHAVIOR,
    );
    expect(b.values).not.toHaveProperty("arm");
    expect(JSON.stringify(b)).not.toContain("sneaky_third_arm");
    expect(b.redactions).toContainEqual({
      field: "arm",
      reason: "invalid_or_missing",
    });
    // The valid outcome still comes through.
    expect(b.values.bought).toBe(false);
  });

  it("drops undeclared payload keys (allowlist, not denylist)", () => {
    const b = sanitizeBehavior(
      { bought: true, arm: "calm", secret_phone: "9876543210" },
      GUESS_THE_PRICE_BEHAVIOR,
    );
    expect(JSON.stringify(b)).not.toContain("9876543210");
    expect(b.values.bought).toBe(true);
  });
});
