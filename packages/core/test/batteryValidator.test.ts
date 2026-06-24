import { describe, expect, it } from "vitest";
import type { BatteryStudySpec, BatteryItem } from "../src/battery.js";
import {
  preFlightCheckBattery,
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

describe("preFlightCheckBattery — fully passing", () => {
  it("passes every check and is not blocked on the curated 6-item battery", () => {
    const { checks, blocked } = preFlightCheckBattery(validSpec(), opts());
    expect(blocked).toBe(false);
    expect(checks.every((c) => c.status === "pass")).toBe(true);
    // Stable checklist order/ids for the studio UI.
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

describe("preFlightCheckBattery — Bonferroni-corrected power (the blocking one)", () => {
  it("hand-computed requiredN: MDE 0.1 @ α 0.05, k=6 items ⇒ N≥1212 (vs 788 uncorrected)", () => {
    // BONFERRONI: with k=6 items, hold family-wise error at α=0.05 by sizing each
    // item at α/k = 0.05/6 = 0.0083333.
    //   z_{1 − α/(2k)} = zTwoSided(0.0083333) = 2.6382572763  (vs 1.9599639850 at α=0.05)
    //   z_sum          = 2.6382572763 + 0.841621234 = 3.4798785103
    //   perArm         = ceil(3.4798785103^2 * (0.25+0.25) / 0.1^2)
    //                  = ceil(12.1095553... * 0.5 / 0.01) = ceil(605.4777...) = 606
    //   balanced [0.5,0.5] ⇒ base = ceil(606 / 0.5) = 1212; blockSize 4 divides 1212.
    //   ⇒ requiredN = 1212.
    // The SAME item tested ALONE (k=1, α=0.05) needs only perArm 393 ⇒ N 788, so the
    // correction raises N from 788 → 1212 (the price of running a battery of 6).
    // reachable 1211 < 1212 (planned 2000 is fine) ⇒ BLOCK on the panel.
    const res = preFlightCheckBattery(validSpec(), opts({ reachableN: 1211 }));
    const power = byId(res.checks, "power");
    expect(power.status).toBe("block");
    expect(power.detail).toBe(
      "need N≥1212 @ MDE 0.1, 6 items (Bonferroni α/6), reachable 1211, planned 2000",
    );
    expect(res.blocked).toBe(true);

    // Exactly at the boundary (reachable 1212) ⇒ passes.
    const atBoundary = preFlightCheckBattery(
      validSpec(),
      opts({ reachableN: 1212 }),
    );
    expect(byId(atBoundary.checks, "power").status).toBe("pass");
  });

  it("a panel sized for the UNCORRECTED single-outcome N (788) is NOT enough for the battery", () => {
    // 788 would pass a single-outcome study at MDE 0.1/α 0.05, but the 6-item
    // battery needs 1212 — the Bonferroni correction is what blocks it.
    const res = preFlightCheckBattery(validSpec(), opts({ reachableN: 788 }));
    const power = byId(res.checks, "power");
    expect(power.status).toBe("block");
    expect(power.detail).toContain("need N≥1212");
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
      "need N≥1212 @ MDE 0.1, 6 items (Bonferroni α/6), reachable 100000, planned 800",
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
  // A battery template DERIVED from a given item set: its curated `batteryItems`
  // and `measures` are exactly those items, so the trust-root verbatim check
  // PASSES for that authored set and the targeted failing row is the one under
  // test. (The curated template's verbatim lock against TAMPERED items is
  // exercised in battery.test.ts.) This is the legitimate "custom battery
  // template" path — a battery validated against the template it declares.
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
  /** opts whose template is derived from `items` (verbatim match ⇒ schema passes). */
  const optsFor = (items: BatteryItem[], over: Partial<BatteryPreFlightOpts> = {}) =>
    opts({ template: customTemplateFor(items), ...over });

  function twoDocumentedItems(): BatteryItem[] {
    return [
      {
        id: "decoy_app_plan",
        effect: "decoy",
        controlCopy: "A or B",
        treatmentCopy: "A or B or decoy",
        choices: [
          { label: "A", value: "a" },
          { label: "B", value: "b" },
        ],
        outcomeField: "chose_premium",
        trueDirection: "treatment_higher",
      },
      {
        id: "default_charity_addon",
        effect: "default",
        controlCopy: "unchecked add-on",
        treatmentCopy: "checked add-on",
        choices: [
          { label: "Add", value: "add" },
          { label: "No", value: "no" },
        ],
        outcomeField: "added_donation",
        trueDirection: "treatment_higher",
      },
    ];
  }

  it("blocks on a missing comprehension check", () => {
    const res = preFlightCheckBattery(
      validSpec(),
      opts({ hasComprehensionCheck: false }),
    );
    expect(byId(res.checks, "comprehension_gate").status).toBe("block");
    expect(res.blocked).toBe(true);
  });

  it("blocks when the spec sets comprehensionRequired=false even if opts claims one is present (codex P2)", () => {
    // The authored spec is authoritative: a battery declaring it does NOT require a
    // comprehension gate must NOT pass, regardless of the launch-context flag.
    const res = preFlightCheckBattery(
      validSpec({ comprehensionRequired: false }),
      opts({ hasComprehensionCheck: true }),
    );
    const cg = byId(res.checks, "comprehension_gate");
    expect(cg.status).toBe("block");
    expect(cg.detail).toContain("comprehensionRequired=false");
    expect(res.blocked).toBe(true);
  });

  it("blocks on a demand-cue phrase in ANY item's copy", () => {
    // The cue lives in the (custom-template-canonical) item copy; the lint catches
    // it even when the spec verbatim-matches its declared template.
    const items = twoDocumentedItems().map((it, idx) =>
      idx === 1
        ? { ...it, treatmentCopy: "Obviously you should add the donation." }
        : it,
    );
    const res = preFlightCheckBattery(validSpec({ items }), optsFor(items));
    expect(byId(res.checks, "schema_valid").status).toBe("pass");
    const lint = byId(res.checks, "demand_cue_lint");
    expect(lint.status).toBe("block");
    // "obviously" (and "you should") are demand cues from the shared list.
    expect(lint.detail).toContain("obviously");
    expect(res.blocked).toBe(true);
  });

  it("blocks on a demand-cue phrase in a CHOICE LABEL, not just the copy (codex P2)", () => {
    // The copy is clean, but a participant-facing choice label carries a cue.
    const items = twoDocumentedItems().map((it, idx) =>
      idx === 0
        ? {
            ...it,
            choices: [
              { label: "Obviously the premium plan", value: "a" },
              { label: "B", value: "b" },
            ],
          }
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
    // A custom battery template whose curated items match the spec AND whose schema
    // ids are identical — so the template-aware schema_valid PASSES (verbatim items,
    // matching ids), leaving the firewall as the row under test.
    const items = twoDocumentedItems();
    const sameSchemaTemplate = {
      ...customTemplateFor(items),
      behaviorSchemaId: "shared.v1",
      personaSchemaId: "shared.v1",
    };
    const res = preFlightCheckBattery(
      validSpec({
        personaSchema: "shared.v1",
        behaviorSchema: "shared.v1",
        items,
      }),
      opts({ template: sameSchemaTemplate }),
    );
    expect(byId(res.checks, "schema_valid").status).toBe("pass");
    const fw = byId(res.checks, "firewall_no_leakage");
    expect(fw.status).toBe("block");
    expect(fw.detail).toContain("must differ from behavior schema");
    expect(res.blocked).toBe(true);
  });

  it("blocks on an off-schema spec (schema_valid carries the parse issues, dependents defer)", () => {
    const res = preFlightCheckBattery(
      validSpec({ items: [] }),
      opts(),
    );
    const sv = byId(res.checks, "schema_valid");
    expect(sv.status).toBe("block");
    expect(sv.detail).toContain("invalid battery spec:");
    expect(byId(res.checks, "manipulation_present").status).toBe("block");
    expect(byId(res.checks, "power").status).toBe("block");
    expect(byId(res.checks, "firewall_no_leakage").status).toBe("block");
    // opts-only check still reports normally.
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

  it("manipulation_present surfaces a per-item identical-copy block (parse also blocks it)", () => {
    // Build a spec whose schema_valid will also flag it, but assert the
    // manipulation row defers cleanly to schema_valid (no throw).
    const items = twoDocumentedItems().map((it, idx) =>
      idx === 0 ? { ...it, treatmentCopy: it.controlCopy } : it,
    );
    const res = preFlightCheckBattery(validSpec({ items }), optsFor(items));
    expect(byId(res.checks, "schema_valid").status).toBe("block");
    expect(byId(res.checks, "manipulation_present").status).toBe("block");
    expect(res.blocked).toBe(true);
  });
});

describe("preFlightCheckBattery — template envelope at the gate (codex P2)", () => {
  it("blocks a battery whose item outcome doesn't fit the provided template", () => {
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i, idx) =>
      idx === 0 ? { ...i, outcomeField: "not_a_measure" } : i,
    );
    const res = preFlightCheckBattery(validSpec({ items }), opts());
    const sv = byId(res.checks, "schema_valid");
    expect(sv.status).toBe("block");
    expect(sv.detail).toContain("not a measure of template");
    expect(res.blocked).toBe(true);
  });

  it("blocks a battery with a mismatched behavior schema id at the gate", () => {
    const res = preFlightCheckBattery(
      validSpec({ behaviorSchema: "wrong.v1" }),
      opts(),
    );
    expect(byId(res.checks, "schema_valid").status).toBe("block");
    expect(res.blocked).toBe(true);
  });
});

describe("preFlightCheckBattery — single-outcome path untouched", () => {
  it("the curated template's own item copy is demand-cue clean", () => {
    const res = preFlightCheckBattery(validSpec(), opts());
    expect(byId(res.checks, "demand_cue_lint").status).toBe("pass");
  });
});
