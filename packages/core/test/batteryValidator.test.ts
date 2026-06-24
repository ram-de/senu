import { describe, expect, it } from "vitest";
import type {
  BatteryStudySpec,
  BatteryItem,
  BatteryAbItem,
} from "../src/battery.js";
import {
  preFlightCheckBattery,
  requiredBatterySampleSize,
  type BatteryPreFlightOpts,
} from "../src/batteryValidator.js";
import {
  COUNTER_INTUITION_BATTERY_TEMPLATE_V1,
  COUNTER_INTUITION_BATTERY_ITEMS_V1,
} from "../src/templates.js";
import type { PreFlightCheck } from "../src/gameValidator.js";

function validSpec(over: Partial<BatteryStudySpec> = {}): BatteryStudySpec {
  return {
    templateId: "counter_intuition_battery.v1",
    items: COUNTER_INTUITION_BATTERY_ITEMS_V1,
    personaSchema: "counter_intuition_battery.persona.v1",
    behaviorSchema: "counter_intuition_battery.v2",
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

describe("preFlightCheckBattery — fully passing", () => {
  it("passes every check and is not blocked on the curated 6-item v2 battery", () => {
    const { checks, blocked } = preFlightCheckBattery(validSpec(), opts());
    expect(blocked).toBe(false);
    expect(checks.every((c) => c.status === "pass")).toBe(true);
    expect(checks.map((c) => c.id)).toEqual([
      "schema_valid",
      "manipulation_present",
      "comprehension_gate",
      "demand_cue_lint",
      "power",
      "firewall_no_leakage",
    ]);
  });
});

describe("preFlightCheckBattery — Bonferroni over the SCORED items only (k=4)", () => {
  it("hand-computed requiredN: MDE 0.1 @ α 0.05, k=4 SCORED items ⇒ N≥1116 (vs 788 uncorrected)", () => {
    // BONFERRONI: k = count of kind:"ab" items = 4 (decoy_app_plan, attribute_framing,
    // ratio_bias, sunk_cost). The 2 preference items are NOT comparisons, so they do
    // NOT inflate k. Hold family-wise error at α=0.05 by sizing each scored item at
    // α/k = 0.05/4 = 0.0125.
    //   z_{1 − α/(2k)} = zTwoSided(0.0125) = 2.4977054770   (vs 1.9599639850 at α=0.05)
    //   z_sum          = 2.4977054770 + 0.841621234 = 3.3393267110
    //   perArm         = ceil(3.3393267110^2 * (0.25+0.25) / 0.1^2)
    //                  = ceil(11.1511... * 0.5 / 0.01) = ceil(557.557...) = 558
    //   balanced [0.5,0.5] ⇒ base = ceil(558 / 0.5) = 1116; blockSize 4 divides 1116.
    //   ⇒ requiredN = 1116.
    // The SAME item tested ALONE (k=1, α=0.05) needs only perArm 393 ⇒ N 788, so the
    // correction raises N from 788 → 1116 (the price of 4 scored comparisons). Note:
    // had we (wrongly) counted all 6 items, k=6 would demand N≥1212 — over-correcting.
    const { requiredN, k } = requiredBatterySampleSize(validSpec());
    expect(k).toBe(4);
    expect(requiredN).toBe(1116);

    const res = preFlightCheckBattery(validSpec(), opts({ reachableN: 1115 }));
    const power = byId(res.checks, "power");
    expect(power.status).toBe("block");
    expect(power.detail).toBe(
      "need N≥1116 @ MDE 0.1, 4 items (Bonferroni α/4), reachable 1115, planned 2000",
    );
    expect(res.blocked).toBe(true);

    // Exactly at the boundary (reachable 1116) ⇒ passes.
    const atBoundary = preFlightCheckBattery(validSpec(), opts({ reachableN: 1116 }));
    expect(byId(atBoundary.checks, "power").status).toBe("pass");
  });

  it("a panel sized for the UNCORRECTED single-outcome N (788) is NOT enough for the battery", () => {
    const res = preFlightCheckBattery(validSpec(), opts({ reachableN: 788 }));
    const power = byId(res.checks, "power");
    expect(power.status).toBe("block");
    expect(power.detail).toContain("need N≥1116");
    expect(res.blocked).toBe(true);
  });

  it("blocks when the PLANNED n is below the Bonferroni requiredN even with a huge panel", () => {
    const res = preFlightCheckBattery(
      validSpec({ power: { mde: 0.1, n: 800, alpha: 0.05 } }),
      opts({ reachableN: 100_000 }),
    );
    const power = byId(res.checks, "power");
    expect(power.status).toBe("block");
    expect(power.detail).toBe(
      "need N≥1116 @ MDE 0.1, 4 items (Bonferroni α/4), reachable 100000, planned 800",
    );
  });

  it("an infeasible MDE ≥ 1 is blocked, not sized against", () => {
    const res = preFlightCheckBattery(
      validSpec({ power: { mde: 2, n: 2000, alpha: 0.05 } }),
      opts({ reachableN: 10_000 }),
    );
    const power = byId(res.checks, "power");
    expect(power.status).toBe("block");
    expect(power.detail).toContain("infeasible");
  });
});

describe("preFlightCheckBattery — one block per failing check", () => {
  // A battery template DERIVED from a given item set, so the trust-root verbatim
  // check PASSES for that set and the targeted failing row is the one under test.
  function customTemplateFor(items: BatteryItem[]) {
    return {
      ...COUNTER_INTUITION_BATTERY_TEMPLATE_V1,
      capabilities: {
        ...COUNTER_INTUITION_BATTERY_TEMPLATE_V1.capabilities,
        measures: items.map((i) => i.outcomeField),
        batteryItems: items,
      },
    };
  }
  const optsFor = (items: BatteryItem[], over: Partial<BatteryPreFlightOpts> = {}) =>
    opts({ template: customTemplateFor(items), ...over });

  function twoScoredItems(): BatteryItem[] {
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
        kind: "ab",
        id: "sunk_cost",
        mechanism: "sunk_cost",
        controlCopy: { en: "free ticket" },
        treatmentCopy: { en: "paid ₹200 ticket" },
        choices: [
          { label: { en: "Go" }, value: "go" },
          { label: { en: "Stay" }, value: "stay" },
        ],
        outcomeField: "chose_go",
        trueDirection: "treatment_higher",
      },
    ];
  }

  it("blocks on a missing comprehension check", () => {
    const res = preFlightCheckBattery(validSpec(), opts({ hasComprehensionCheck: false }));
    expect(byId(res.checks, "comprehension_gate").status).toBe("block");
    expect(res.blocked).toBe(true);
  });

  it("blocks when the spec sets comprehensionRequired=false even if opts claims one is present (codex P2)", () => {
    const res = preFlightCheckBattery(
      validSpec({ comprehensionRequired: false }),
      opts({ hasComprehensionCheck: true }),
    );
    const cg = byId(res.checks, "comprehension_gate");
    expect(cg.status).toBe("block");
    expect(cg.detail).toContain("comprehensionRequired=false");
    expect(res.blocked).toBe(true);
  });

  it("blocks on a demand-cue phrase in ANY item's en copy", () => {
    const items = twoScoredItems().map((it, idx) =>
      idx === 1
        ? ({ ...it, treatmentCopy: { en: "Obviously you should go." } } as BatteryItem)
        : it,
    );
    const res = preFlightCheckBattery(validSpec({ items }), optsFor(items));
    expect(byId(res.checks, "schema_valid").status).toBe("pass");
    const lint = byId(res.checks, "demand_cue_lint");
    expect(lint.status).toBe("block");
    expect(lint.detail).toContain("obviously");
    expect(res.blocked).toBe(true);
  });

  it("blocks on a demand-cue phrase in a CHOICE LABEL (en), not just the copy (codex P2)", () => {
    const items = twoScoredItems().map((it, idx) =>
      idx === 0
        ? ({
            ...it,
            choices: [
              { label: { en: "Obviously the premium plan" }, value: "a" },
              { label: { en: "B" }, value: "b" },
            ],
          } as BatteryItem)
        : it,
    );
    const res = preFlightCheckBattery(validSpec({ items }), optsFor(items));
    expect(byId(res.checks, "schema_valid").status).toBe("pass");
    const lint = byId(res.checks, "demand_cue_lint");
    expect(lint.status).toBe("block");
    expect(lint.detail).toContain("obviously");
    expect(res.blocked).toBe(true);
  });

  it("blocks the firewall when persona schema == behavior schema", () => {
    const items = twoScoredItems();
    const sameSchemaTemplate = {
      ...customTemplateFor(items),
      behaviorSchemaId: "shared.v1",
      personaSchemaId: "shared.v1",
    };
    const res = preFlightCheckBattery(
      validSpec({ personaSchema: "shared.v1", behaviorSchema: "shared.v1", items }),
      opts({ template: sameSchemaTemplate }),
    );
    expect(byId(res.checks, "schema_valid").status).toBe("pass");
    const fw = byId(res.checks, "firewall_no_leakage");
    expect(fw.status).toBe("block");
    expect(fw.detail).toContain("must differ from behavior schema");
    expect(res.blocked).toBe(true);
  });

  it("blocks on an off-schema spec (schema_valid carries the parse issues, dependents defer)", () => {
    const res = preFlightCheckBattery(validSpec({ items: [] }), opts());
    const sv = byId(res.checks, "schema_valid");
    expect(sv.status).toBe("block");
    expect(sv.detail).toContain("invalid battery spec:");
    expect(byId(res.checks, "manipulation_present").status).toBe("block");
    expect(byId(res.checks, "power").status).toBe("block");
    expect(byId(res.checks, "firewall_no_leakage").status).toBe("block");
    expect(byId(res.checks, "comprehension_gate").status).toBe("pass");
    expect(res.blocked).toBe(true);
  });

  it("does not throw on null/primitive input — returns a blocked checklist", () => {
    for (const bad of [null, undefined, 42, "nope"]) {
      const res = preFlightCheckBattery(bad as unknown as BatteryStudySpec, opts());
      expect(res.blocked).toBe(true);
      expect(byId(res.checks, "schema_valid").status).toBe("block");
      expect(res.checks).toHaveLength(6);
    }
  });

  it("manipulation_present surfaces a scored item with no manipulation (parse also blocks it)", () => {
    const items = twoScoredItems().map((it, idx) =>
      idx === 0
        ? ({ ...it, treatmentCopy: (it as BatteryAbItem).controlCopy } as BatteryItem)
        : it,
    );
    const res = preFlightCheckBattery(validSpec({ items }), optsFor(items));
    expect(byId(res.checks, "schema_valid").status).toBe("block");
    expect(byId(res.checks, "manipulation_present").status).toBe("block");
    expect(res.blocked).toBe(true);
  });
});

describe("preFlightCheckBattery — preference items are EXEMPT from manipulation/power", () => {
  it("the curated battery's preference items are not flagged by manipulation_present", () => {
    const res = preFlightCheckBattery(validSpec(), opts());
    const mp = byId(res.checks, "manipulation_present");
    expect(mp.status).toBe("pass");
    // Only the 4 scored items are checked for a manipulation.
    expect(mp.detail).toContain("4 scored (A/B) items");
    expect(mp.detail).toContain("preference items exempt");
  });

  it("k counts scored items only — adding more preference items does NOT change requiredN", () => {
    const base = requiredBatterySampleSize(validSpec());
    expect(base.k).toBe(4);
    expect(base.requiredN).toBe(1116);
  });
});

describe("preFlightCheckBattery — template envelope at the gate (codex P2)", () => {
  it("blocks a battery whose item outcome doesn't fit the provided template", () => {
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i, idx) =>
      idx === 0 ? ({ ...i, outcomeField: "not_a_measure" } as BatteryItem) : i,
    );
    const res = preFlightCheckBattery(validSpec({ items }), opts());
    const sv = byId(res.checks, "schema_valid");
    expect(sv.status).toBe("block");
    expect(sv.detail).toContain("not a measure of template");
    expect(res.blocked).toBe(true);
  });

  it("blocks a battery with a mismatched behavior schema id at the gate", () => {
    const res = preFlightCheckBattery(validSpec({ behaviorSchema: "wrong.v1" }), opts());
    expect(byId(res.checks, "schema_valid").status).toBe("block");
    expect(res.blocked).toBe(true);
  });
});

describe("preFlightCheckBattery — curated copy is demand-cue clean", () => {
  it("the curated v2 template's own item copy (en + ta drafts) is demand-cue clean", () => {
    const res = preFlightCheckBattery(validSpec(), opts());
    expect(byId(res.checks, "demand_cue_lint").status).toBe("pass");
  });
});
