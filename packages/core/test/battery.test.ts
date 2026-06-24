import { describe, expect, it } from "vitest";
import {
  parseBatterySpec,
  safeParseBatterySpec,
  BatterySpecError,
  localized,
  isAbItem,
  isPreferenceItem,
  abItemHasManipulation,
  type BatteryStudySpec,
  type BatteryItem,
  type BatteryAbItem,
  type BatteryPreferenceItem,
  type BatterySpecTemplate,
} from "../src/battery.js";
import {
  getGameTemplate,
  COUNTER_INTUITION_BATTERY_TEMPLATE_V1,
  COUNTER_INTUITION_BATTERY_ITEMS_V1,
} from "../src/templates.js";
import {
  getBehaviorSchema,
  COUNTER_INTUITION_BATTERY_V1,
  COUNTER_INTUITION_BATTERY_V2,
} from "../src/exportEnvelope.js";

/** One minimal SCORED (AB) item + one FORWARD (preference) item, so the battery
 * has the required ≥1 scored item AND exercises both kinds. */
function twoItems(): BatteryItem[] {
  return [
    {
      kind: "ab",
      id: "decoy_app_plan",
      mechanism: "context_comparison",
      controlCopy: { en: "A or B" },
      treatmentCopy: { en: "A or B or decoy" },
      choices: [
        { label: { en: "A" }, value: "a" },
        { label: { en: "B" }, value: "b" },
      ],
      outcomeField: "chose_target_plan",
      trueDirection: "treatment_higher",
    },
    {
      kind: "preference",
      id: "payout_format",
      mechanism: "preference",
      copy: { en: "₹40 — how?" },
      choices: [
        { label: { en: "UPI" }, value: "upi" },
        { label: { en: "Recharge" }, value: "recharge" },
      ],
      outcomeField: "chose_recharge",
      trueDirection: null,
    },
  ];
}

/** A valid spec over the curated v2 items, reachable above the Bonferroni
 * requiredN (1116 for MDE 0.1 / α 0.05 / k=4 scored items). */
function validSpec(over: Partial<BatteryStudySpec> = {}): BatteryStudySpec {
  return {
    templateId: "counter_intuition_battery.v2",
    items: COUNTER_INTUITION_BATTERY_ITEMS_V1,
    personaSchema: "counter_intuition_battery.persona.v1",
    behaviorSchema: "counter_intuition_battery.v2",
    randomization: { blockSize: 4, allocation: [0.5, 0.5] },
    power: { mde: 0.1, n: 2000, alpha: 0.05 },
    comprehensionRequired: true,
    ...over,
  };
}

// ---------------------------------------------------------------------------
// Spec parse — round-trip + rejects + the kind discriminator
// ---------------------------------------------------------------------------

describe("parseBatterySpec", () => {
  it("round-trips a valid battery spec into a typed BatteryStudySpec", () => {
    const spec = parseBatterySpec(validSpec({ items: twoItems() }));
    expect(spec.templateId).toBe("counter_intuition_battery.v2");
    expect(spec.items).toHaveLength(2);
    expect(spec.items[0]!.id).toBe("decoy_app_plan");
    expect(spec.items[0]!.kind).toBe("ab");
    expect(spec.items[1]!.kind).toBe("preference");
    expect(spec.randomization.allocation).toEqual([0.5, 0.5]);
    expect(spec.comprehensionRequired).toBe(true);
  });

  it("round-trips the kind discriminator + mechanism + bilingual copy", () => {
    const spec = parseBatterySpec(validSpec({ items: twoItems() }));
    const ab = spec.items[0]!;
    const pref = spec.items[1]!;
    expect(isAbItem(ab)).toBe(true);
    expect(isPreferenceItem(pref)).toBe(true);
    if (ab.kind === "ab") {
      expect(ab.mechanism).toBe("context_comparison");
      expect(ab.controlCopy.en).toBe("A or B");
      expect(ab.trueDirection).toBe("treatment_higher");
    }
    if (pref.kind === "preference") {
      expect(pref.mechanism).toBe("preference");
      expect(pref.copy.en).toBe("₹40 — how?");
      expect(pref.trueDirection).toBeNull();
    }
  });

  it("rejects a preference item that carries a non-null trueDirection", () => {
    const items = twoItems();
    // Force a trueDirection onto the preference item (it must be null).
    const bad = { ...(items[1] as BatteryPreferenceItem), trueDirection: "treatment_higher" };
    const res = safeParseBatterySpec(validSpec({ items: [items[0]!, bad as unknown as BatteryItem] }));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      // zod discriminated-union: the preference variant requires trueDirection: null.
      expect(res.issues.some((i) => /trueDirection/.test(i))).toBe(true);
    }
  });

  it("rejects an AB item with a null trueDirection (must be non-null)", () => {
    const items = twoItems();
    const bad = { ...(items[0] as BatteryAbItem), trueDirection: null };
    const res = safeParseBatterySpec(
      validSpec({ items: [bad as unknown as BatteryItem, items[1]!] }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /trueDirection/.test(i))).toBe(true);
    }
  });

  it("rejects an unknown kind (discriminated union has only ab|preference)", () => {
    const items = twoItems();
    const bad = { ...items[0], kind: "mystery" };
    const res = safeParseBatterySpec(
      validSpec({ items: [bad as unknown as BatteryItem, items[1]!] }),
    );
    expect(res.ok).toBe(false);
  });

  it("rejects a battery with zero items (structural min(1))", () => {
    const res = safeParseBatterySpec(validSpec({ items: [] }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.issues.some((i) => i.startsWith("items"))).toBe(true);
  });

  it("rejects a battery of ONLY preference items (needs ≥1 scored AB item)", () => {
    const pref = twoItems()[1]!;
    const pref2 = { ...(pref as BatteryPreferenceItem), id: "language_choice", outcomeField: "chose_tamil" };
    const res = safeParseBatterySpec(validSpec({ items: [pref, pref2] }));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /at least one item must be SCORED/.test(i))).toBe(
        true,
      );
    }
  });

  it("rejects an AB item whose copy AND choices are identical across arms (no manipulation)", () => {
    // Same copy + no per-arm choices ⇒ nothing under test.
    const ab: BatteryAbItem = {
      kind: "ab",
      id: "decoy_app_plan",
      mechanism: "context_comparison",
      controlCopy: { en: "same" },
      treatmentCopy: { en: "same" },
      choices: [
        { label: { en: "A" }, value: "a" },
        { label: { en: "B" }, value: "b" },
      ],
      outcomeField: "chose_target_plan",
      trueDirection: "treatment_higher",
    };
    expect(() => parseBatterySpec(validSpec({ items: [ab] }))).toThrow(
      /no manipulation under test/,
    );
  });

  it("ACCEPTS an AB item whose copy is identical but whose CHOICE SET differs (decoy-style)", () => {
    const ab: BatteryAbItem = {
      kind: "ab",
      id: "decoy_app_plan",
      mechanism: "context_comparison",
      controlCopy: { en: "same" },
      treatmentCopy: { en: "same" },
      choices: [
        { label: { en: "A" }, value: "a" },
        { label: { en: "B" }, value: "b" },
      ],
      controlChoices: [
        { label: { en: "A" }, value: "a" },
        { label: { en: "B" }, value: "b" },
      ],
      treatmentChoices: [
        { label: { en: "A" }, value: "a" },
        { label: { en: "B" }, value: "b" },
        { label: { en: "decoy" }, value: "d" },
      ],
      outcomeField: "chose_target_plan",
      trueDirection: "treatment_higher",
    };
    const spec = parseBatterySpec(validSpec({ items: [ab] }));
    expect(spec.items).toHaveLength(1);
    expect(abItemHasManipulation(spec.items[0] as BatteryAbItem)).toBe(true);
  });

  it("rejects an AB item whose ONLY difference is in the draft ta labels (en is a no-op) — codex P2", () => {
    // English (authoritative) copy + choices are identical across arms; only the
    // Tamil draft choice labels differ. An English participant sees NO manipulation,
    // so this must NOT pass — a ta-only diff cannot satisfy the manipulation gate.
    const ab: BatteryAbItem = {
      kind: "ab",
      id: "decoy_app_plan",
      mechanism: "context_comparison",
      controlCopy: { en: "same", ta: "தமிழ் A" },
      treatmentCopy: { en: "same", ta: "தமிழ் B" }, // ta differs, en identical
      choices: [
        { label: { en: "A" }, value: "a" },
        { label: { en: "B" }, value: "b" },
      ],
      controlChoices: [
        { label: { en: "A", ta: "அ-control" }, value: "a" },
        { label: { en: "B" }, value: "b" },
      ],
      treatmentChoices: [
        { label: { en: "A", ta: "அ-treatment" }, value: "a" }, // only ta differs
        { label: { en: "B" }, value: "b" },
      ],
      outcomeField: "chose_target_plan",
      trueDirection: "treatment_higher",
    };
    expect(abItemHasManipulation(ab)).toBe(false);
    expect(() => parseBatterySpec(validSpec({ items: [ab] }))).toThrow(
      /no manipulation under test/,
    );
  });

  it("rejects duplicate item ids", () => {
    const base = twoItems();
    const items = base.map((it, idx) =>
      idx === 1 ? ({ ...it, id: base[0]!.id } as BatteryItem) : it,
    );
    const res = safeParseBatterySpec(validSpec({ items }));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /duplicate item id "decoy_app_plan"/.test(i))).toBe(
        true,
      );
    }
  });

  it("rejects an item with fewer than two choices", () => {
    const items = twoItems().map((it, idx) =>
      idx === 0 ? ({ ...it, choices: [{ label: { en: "A" }, value: "a" }] } as BatteryItem) : it,
    );
    const res = safeParseBatterySpec(validSpec({ items }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.issues.some((i) => /choices/.test(i))).toBe(true);
  });

  it("rejects a localized label with an empty en string", () => {
    const items = twoItems().map((it, idx) =>
      idx === 0
        ? ({
            ...it,
            choices: [
              { label: { en: "" }, value: "a" },
              { label: { en: "B" }, value: "b" },
            ],
          } as BatteryItem)
        : it,
    );
    const res = safeParseBatterySpec(validSpec({ items }));
    expect(res.ok).toBe(false);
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
    const res = safeParseBatterySpec(
      validSpec({ randomization: { blockSize: 3, allocation: [0.5, 0.5] } }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /whole number ≥ 1 per arm/.test(i))).toBe(true);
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
        measures: ["chose_target_plan", "chose_recharge"],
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
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((it, idx) =>
      idx === 0 ? ({ ...it, outcomeField: "not_a_measure" } as BatteryItem) : it,
    );
    const res = safeParseBatterySpec(validSpec({ items }), template);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /not a measure of template/.test(i))).toBe(true);
    }
  });

  it("rejects an item id not in the template's curated item set (would drop at export, codex P2)", () => {
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i, idx) =>
      idx === 0 ? ({ ...i, id: "brand_new_item_id" } as BatteryItem) : i,
    );
    const res = safeParseBatterySpec(validSpec({ items }), template);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /is not a curated item of template/.test(i))).toBe(
        true,
      );
    }
  });

  it("rejects flipping a curated item's locked trueDirection (trust root, codex P2)", () => {
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) =>
      i.id === "decoy_app_plan"
        ? ({ ...i, trueDirection: "control_higher" } as BatteryItem)
        : i,
    );
    const res = safeParseBatterySpec(validSpec({ items }), template);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /must match.*canonical item verbatim/.test(i))).toBe(
        true,
      );
    }
  });

  it("rejects overriding a curated item's locked outcomeField (trust root, codex P2)", () => {
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) =>
      i.id === "sunk_cost"
        ? ({ ...i, outcomeField: "chose_target_plan" } as BatteryItem)
        : i,
    );
    const res = safeParseBatterySpec(validSpec({ items }), template);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /must match.*canonical item verbatim/.test(i))).toBe(
        true,
      );
    }
  });

  it("rejects altering a curated item's participant-facing COPY while keeping its id (codex P2)", () => {
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) =>
      i.id === "sunk_cost" && i.kind === "ab"
        ? ({
            ...i,
            treatmentCopy: { ...i.treatmentCopy, en: i.treatmentCopy.en + " (hurry!)" },
          } as BatteryItem)
        : i,
    );
    const res = safeParseBatterySpec(validSpec({ items }), template);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /must match.*canonical item verbatim/.test(i))).toBe(
        true,
      );
    }
  });

  it("rejects altering a curated item's bilingual ta draft while keeping its id", () => {
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) =>
      i.id === "sunk_cost" && i.kind === "ab"
        ? ({ ...i, controlCopy: { ...i.controlCopy, ta: "TAMPERED" } } as BatteryItem)
        : i,
    );
    const res = safeParseBatterySpec(validSpec({ items }), template);
    expect(res.ok).toBe(false);
  });

  it("accepts the curated items VERBATIM against their template (the trust-root happy path)", () => {
    const spec = parseBatterySpec(validSpec(), template);
    expect(spec.items).toHaveLength(6);
  });

  it("rejects a battery pointed at a NON-battery template (no batteryItems, codex P2)", () => {
    const singleOutcomeLike: BatterySpecTemplate = {
      id: "counter_intuition_battery.v2",
      behaviorSchemaId: "counter_intuition_battery.v2",
      personaSchemaId: "counter_intuition_battery.persona.v1",
      capabilities: {
        maxArms: 2,
        arms: [
          { name: "control", role: "baseline" },
          { name: "treatment", role: "manipulation" },
        ],
        measures: ["chose_target_plan"],
        covariates: [],
      },
    };
    const res = safeParseBatterySpec(validSpec(), singleOutcomeLike);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.issues.some((i) => /is not a battery template/.test(i))).toBe(true);
    }
  });

  it("skips the template layer when no template is passed", () => {
    const items = twoItems().map((it, idx) =>
      idx === 0 ? ({ ...it, outcomeField: "anything_goes", id: "any_id" } as BatteryItem) : it,
    );
    const spec = parseBatterySpec(validSpec({ items }));
    expect(spec.items[0]!.outcomeField).toBe("anything_goes");
  });
});

describe("decoy_app_plan per-arm choices (codex P2)", () => {
  it("control never sees the treatment-only decoy; treatment adds it", () => {
    const decoy = COUNTER_INTUITION_BATTERY_ITEMS_V1.find(
      (i) => i.id === "decoy_app_plan",
    ) as BatteryAbItem;
    const controlValues = (decoy.controlChoices ?? decoy.choices).map((c) => c.value);
    const treatmentValues = (decoy.treatmentChoices ?? decoy.choices).map((c) => c.value);
    // The decoy (₹299/1.5GB) is ONLY in treatment.
    expect(controlValues).not.toContain("plan_299_1_5gb");
    expect(treatmentValues).toContain("plan_299_1_5gb");
    expect(controlValues).toEqual(["plan_179", "plan_299_2gb"]);
    expect(treatmentValues).toEqual(["plan_179", "plan_299_1_5gb", "plan_299_2gb"]);
  });
});

describe("localized()", () => {
  it("returns en by default and ta when requested; falls back to en when ta is absent", () => {
    expect(localized({ en: "Hello", ta: "வணக்கம்" })).toBe("Hello");
    expect(localized({ en: "Hello", ta: "வணக்கம்" }, "ta")).toBe("வணக்கம்");
    expect(localized({ en: "Hello" }, "ta")).toBe("Hello");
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
// Template registry — the v2 curated item set
// ---------------------------------------------------------------------------

describe("COUNTER_INTUITION_BATTERY_TEMPLATE_V1 registry", () => {
  it("is resolvable and getGameTemplate still serves the single-outcome template too", () => {
    expect(getGameTemplate("counter_intuition_battery.v2")?.name).toBe(
      "Counter-Intuition Battery",
    );
    expect(getGameTemplate("guess_the_price.v1")?.name).toBe("Guess the Price");
  });

  it("registers exactly the 6 v2 items: 4 scored (ab) + 2 forward (preference)", () => {
    const byItemId = new Map(COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) => [i.id, i]));
    expect(COUNTER_INTUITION_BATTERY_ITEMS_V1).toHaveLength(6);

    const scored = COUNTER_INTUITION_BATTERY_ITEMS_V1.filter((i) => i.kind === "ab");
    const forward = COUNTER_INTUITION_BATTERY_ITEMS_V1.filter(
      (i) => i.kind === "preference",
    );
    expect(scored.map((i) => i.id)).toEqual([
      "decoy_app_plan",
      "attribute_framing",
      "ratio_bias",
      "sunk_cost",
    ]);
    expect(forward.map((i) => i.id)).toEqual(["payout_format", "language_choice"]);

    // Every scored item carries a NON-null trueDirection.
    for (const s of scored) expect(s.trueDirection).not.toBeNull();
    // Every forward item carries null + mechanism "preference".
    for (const f of forward) {
      expect(f.trueDirection).toBeNull();
      expect(f.mechanism).toBe("preference");
    }

    // Mechanisms on the scored items.
    expect((byItemId.get("decoy_app_plan") as BatteryAbItem).mechanism).toBe(
      "context_comparison",
    );
    expect((byItemId.get("attribute_framing") as BatteryAbItem).mechanism).toBe("framing");
    expect((byItemId.get("ratio_bias") as BatteryAbItem).mechanism).toBe(
      "denominator_neglect",
    );
    expect((byItemId.get("sunk_cost") as BatteryAbItem).mechanism).toBe("sunk_cost");
  });

  it("every scored item is a valid mini-A/B (a real manipulation, ≥2 choices)", () => {
    for (const item of COUNTER_INTUITION_BATTERY_ITEMS_V1) {
      expect(item.choices.length).toBeGreaterThanOrEqual(2);
      expect(item.outcomeField.length).toBeGreaterThan(0);
      if (item.kind === "ab") {
        expect(abItemHasManipulation(item)).toBe(true);
      }
    }
  });

  it("the curated 6-item template parses as a valid battery spec", () => {
    const spec = parseBatterySpec(validSpec());
    expect(spec.items).toHaveLength(6);
  });

  it("registers the v2 behavior schema: arm+outcome for each scored item, outcome-only for forward items", () => {
    // The v2 item set projects through the v2 behavior schema (codex P1: the schema
    // id is the versioned contract, so the new paths got a new id).
    expect(getBehaviorSchema("counter_intuition_battery.v2")?.id).toBe(
      "counter_intuition_battery.v2",
    );
    const names = new Set(COUNTER_INTUITION_BATTERY_V2.fields.map((f) => f.name));
    for (const item of COUNTER_INTUITION_BATTERY_ITEMS_V1) {
      expect(names.has(`${item.id}.outcome`)).toBe(true);
      if (item.kind === "ab") {
        expect(names.has(`${item.id}.arm`)).toBe(true);
      } else {
        // A forward preference item declares NO arm field.
        expect(names.has(`${item.id}.arm`)).toBe(false);
      }
    }
  });

  it("keeps the LEGACY v1 behavior schema registered (frozen for old rows — codex P1)", () => {
    const v1 = getBehaviorSchema("counter_intuition_battery.v1");
    expect(v1?.id).toBe("counter_intuition_battery.v1");
    // The v1 schema still carries the ORIGINAL item paths so old rows project, not
    // the v2 ids — proving the version bump didn't drop legacy data.
    const v1Names = new Set(v1!.fields.map((f) => f.name));
    expect(v1Names.has("choice_overload_biscuits.outcome")).toBe(true);
    expect(v1Names.has("zero_price_chocolate.outcome")).toBe(true);
    // The v2-only item ids are NOT in the v1 schema.
    expect(v1Names.has("attribute_framing.outcome")).toBe(false);
  });
});
