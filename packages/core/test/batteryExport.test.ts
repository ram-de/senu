import { describe, expect, it } from "vitest";
import {
  sanitizeBehavior,
  splitBatteryDataProducts,
  splitDataProducts,
  buildSenuExportEnvelope,
  COUNTER_INTUITION_BATTERY_V1,
  GUESS_THE_PRICE_V1,
  type BatteryItemExportDescriptor,
  type RawEnvelopeRow,
} from "../src/exportEnvelope.js";
import {
  buildBatteryPayload,
  assignBatteryItemArm,
} from "../src/batteryRuntime.js";
import { COUNTER_INTUITION_BATTERY_ITEMS_V1 } from "../src/templates.js";

const ITEMS: BatteryItemExportDescriptor[] =
  COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) => ({
    id: i.id,
    metric: "conversion",
    trueDirection: i.trueDirection,
  }));

function buildSanitizedBattery() {
  const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((it, idx) => ({
    id: it.id,
    arm: assignBatteryItemArm("tok_export", it.id),
    // Alternate true/false so the booleans are exercised both ways.
    outcome: idx % 2 === 0,
  }));
  const payload = buildBatteryPayload({
    persona: {
      risk_appetite: "high",
      shopping_frequency: "often",
      language_preference: "tamil",
    },
    items,
    reason: "free text that must never export",
  });
  return {
    behavior: sanitizeBehavior(payload, COUNTER_INTUITION_BATTERY_V1),
    items,
  };
}

describe("splitBatteryDataProducts — one ab_outcome per item + persona", () => {
  it("emits exactly 6 ab_outcome blocks with the right item ids + trueDirections", () => {
    const { behavior } = buildSanitizedBattery();
    const split = splitBatteryDataProducts(
      behavior,
      COUNTER_INTUITION_BATTERY_V1,
      ITEMS,
    );
    expect(split).not.toBeNull();
    if (!split) return;
    expect(split.abOutcomes).toHaveLength(6);

    const byId = new Map(split.abOutcomes.map((o) => [o.itemId, o]));
    for (const it of COUNTER_INTUITION_BATTERY_ITEMS_V1) {
      const block = byId.get(it.id);
      expect(block, `ab_outcome for ${it.id}`).toBeTruthy();
      expect(block!.kind).toBe("ab_outcome");
      expect(block!.trueDirection).toBe(it.trueDirection);
      expect(block!.metric).toBe("conversion");
      expect(block!.primaryOutcome).toBe(`${it.id}.outcome`);
      // The arm survived sanitization (allow-listed control/treatment).
      expect(["control", "treatment"]).toContain(block!.arm);
      // The outcome survived as a boolean.
      expect(typeof block!.outcome).toBe("boolean");
    }
  });

  it("the persona profile carries the 3 covariates and NOT any per-item field", () => {
    const { behavior } = buildSanitizedBattery();
    const split = splitBatteryDataProducts(
      behavior,
      COUNTER_INTUITION_BATTERY_V1,
      ITEMS,
    )!;
    expect(split.personaProfile.kind).toBe("persona_profile");
    expect(Object.keys(split.personaProfile.values).sort()).toEqual([
      "languagePreference",
      "riskAppetite",
      "shoppingFrequency",
    ]);
    // No per-item arm/outcome leaks into the persona profile.
    for (const k of Object.keys(split.personaProfile.values)) {
      expect(k).not.toContain(".arm");
      expect(k).not.toContain(".outcome");
    }
  });

  it("free text is EXCLUDED (recorded as a redaction, never in any block)", () => {
    const { behavior } = buildSanitizedBattery();
    expect(behavior.redactions.some((r) => r.field === "reasonText")).toBe(true);
    const split = splitBatteryDataProducts(
      behavior,
      COUNTER_INTUITION_BATTERY_V1,
      ITEMS,
    )!;
    expect(JSON.stringify(split)).not.toContain("free text that must never export");
  });

  it("a NOVEL item carries trueDirection null (not fabricated)", () => {
    const { behavior } = buildSanitizedBattery();
    const split = splitBatteryDataProducts(
      behavior,
      COUNTER_INTUITION_BATTERY_V1,
      ITEMS,
    )!;
    const novel = split.abOutcomes.find(
      (o) => o.itemId === "payout_format_novel",
    );
    expect(novel?.trueDirection).toBeNull();
  });

  it("returns null when no item descriptors are passed", () => {
    const { behavior } = buildSanitizedBattery();
    expect(
      splitBatteryDataProducts(behavior, COUNTER_INTUITION_BATTERY_V1, []),
    ).toBeNull();
  });
});

describe("buildSenuExportEnvelope — battery rows emit one ab_outcome per item", () => {
  const SALT = "export-salt-battery";

  function batteryRow(participantId: string): RawEnvelopeRow {
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((it, idx) => ({
      id: it.id,
      arm: assignBatteryItemArm(`tok_${participantId}`, it.id),
      outcome: idx % 2 === 0,
    }));
    return {
      studyId: "study_battery",
      attemptId: `att_${participantId}`,
      collegeType: "tier1",
      region: "chennai",
      ageYears: 22,
      arm: "battery",
      attentionPass: true,
      durationS: 120,
      tooFast: false,
      fraudKinds: [],
      verifiedAt: new Date("2026-06-21T12:00:00.000Z"),
      behaviorSchemaId: COUNTER_INTUITION_BATTERY_V1.id,
      rawPayload: buildBatteryPayload({
        persona: {
          risk_appetite: "high",
          shopping_frequency: "often",
          language_preference: "tamil",
        },
        items,
      }),
    };
  }

  it("attaches a persona profile + EXACTLY 6 ab_outcome blocks to each surviving row", () => {
    // A k-sized cohort so the demographic cell survives suppression.
    const rows = Array.from({ length: 6 }, (_, i) => batteryRow(`b${i}`));
    const env = buildSenuExportEnvelope(rows, { exportSalt: SALT });
    expect(env.rows.length).toBeGreaterThan(0);
    for (const r of env.rows) {
      expect(r.personaProfile).toBeTruthy();
      expect(r.abOutcomes).toHaveLength(6);
      // No single-outcome block on a battery row (mutually exclusive).
      expect(r.abOutcome).toBeUndefined();
      // Each item's trueDirection rides its block, verbatim.
      const byId = new Map(r.abOutcomes!.map((o) => [o.itemId, o]));
      for (const it of COUNTER_INTUITION_BATTERY_ITEMS_V1) {
        expect(byId.get(it.id)!.trueDirection).toBe(it.trueDirection);
      }
    }
  });

  it("a SUBSET battery row emits ONE ab_outcome per PLAYED item only (no fabricated nulls)", () => {
    // A valid spec may run a curated subset; the runtime records only those items.
    const subset = COUNTER_INTUITION_BATTERY_ITEMS_V1.slice(0, 3);
    const items = subset.map((it, idx) => ({
      id: it.id,
      arm: assignBatteryItemArm("tok_subset", it.id),
      outcome: idx % 2 === 0,
    }));
    const rows = Array.from({ length: 6 }, (_, i) => ({
      studyId: "study_battery_subset",
      attemptId: `att_s${i}`,
      collegeType: "tier1",
      region: "chennai",
      ageYears: 22,
      arm: "battery",
      attentionPass: true,
      durationS: 120,
      tooFast: false,
      fraudKinds: [] as string[],
      verifiedAt: new Date("2026-06-21T12:00:00.000Z"),
      behaviorSchemaId: COUNTER_INTUITION_BATTERY_V1.id,
      rawPayload: buildBatteryPayload({
        persona: { risk_appetite: "low" },
        items,
      }),
    }));
    const env = buildSenuExportEnvelope(rows, { exportSalt: SALT });
    expect(env.rows.length).toBeGreaterThan(0);
    for (const r of env.rows) {
      // Only the 3 played items get blocks — no null fabrications for the other 3.
      expect(r.abOutcomes).toHaveLength(3);
      expect(r.abOutcomes!.map((o) => o.itemId).sort()).toEqual(
        subset.map((i) => i.id).sort(),
      );
      for (const o of r.abOutcomes!) {
        expect(["control", "treatment"]).toContain(o.arm);
        expect(typeof o.outcome).toBe("boolean");
      }
    }
  });

  it("a GUESS-THE-PRICE row still emits a SINGLE abOutcome (single-outcome path intact)", () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({
      studyId: "study_gtp",
      attemptId: `att_g${i}`,
      collegeType: "tier1",
      region: "chennai",
      ageYears: 22,
      arm: "urgent",
      attentionPass: true,
      durationS: 60,
      tooFast: false,
      fraudKinds: [] as string[],
      verifiedAt: new Date("2026-06-21T12:00:00.000Z"),
      behaviorSchemaId: GUESS_THE_PRICE_V1.id,
      rawPayload: {
        persona: {
          price_sensitivity: "high",
          category_familiarity: "familiar",
          bid_direction: "over",
        },
        bought: true,
        arm: "urgent",
      },
    }));
    const env = buildSenuExportEnvelope(rows, { exportSalt: SALT });
    for (const r of env.rows) {
      expect(r.abOutcome).toBeTruthy();
      expect(r.abOutcomes).toBeUndefined();
    }
  });
});

describe("single-outcome splitDataProducts — UNAFFECTED by the battery variant", () => {
  it("still emits exactly one ab_outcome + persona for Guess the Price", () => {
    const payload = {
      persona: {
        price_sensitivity: "high",
        category_familiarity: "familiar",
        bid_direction: "over",
      },
      bought: true,
      arm: "urgent",
    };
    const behavior = sanitizeBehavior(payload, GUESS_THE_PRICE_V1);
    const split = splitDataProducts(behavior, GUESS_THE_PRICE_V1);
    expect(split).not.toBeNull();
    if (!split) return;
    expect(split.abOutcome.kind).toBe("ab_outcome");
    expect(split.abOutcome.metric).toBe("conversion");
    expect(split.abOutcome.arm).toBe("urgent");
    expect(split.abOutcome.outcome).toBe(true);
    // The single-outcome block has no per-item fields.
    expect(split.abOutcome.itemId).toBeUndefined();
    expect(split.abOutcome.trueDirection).toBeUndefined();
  });
});
