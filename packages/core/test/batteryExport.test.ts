import { describe, expect, it } from "vitest";
import {
  sanitizeBehavior,
  splitBatteryDataProducts,
  splitDataProducts,
  buildSenuExportEnvelope,
  BATTERY_EXPORT_LABEL,
  COUNTER_INTUITION_BATTERY_V2,
  GUESS_THE_PRICE_V1,
  type BatteryItemExportDescriptor,
  type RawEnvelopeRow,
} from "../src/exportEnvelope.js";
import {
  buildBatteryPayload,
  assignBatteryItemArm,
} from "../src/batteryRuntime.js";
import { COUNTER_INTUITION_BATTERY_ITEMS_V1 } from "../src/templates.js";

const SCORED_IDS = COUNTER_INTUITION_BATTERY_ITEMS_V1.filter(
  (i) => i.kind === "ab",
).map((i) => i.id);
const FORWARD_IDS = COUNTER_INTUITION_BATTERY_ITEMS_V1.filter(
  (i) => i.kind === "preference",
).map((i) => i.id);

/** Descriptors derived from the curated items (bucket/mechanism/trueDirection). */
const ITEMS: BatteryItemExportDescriptor[] = COUNTER_INTUITION_BATTERY_ITEMS_V1.map(
  (i) => ({
    id: i.id,
    bucket: i.kind === "ab" ? "scored" : "forward",
    metric: "conversion",
    mechanism: i.mechanism,
    trueDirection: i.trueDirection,
  }),
);

function buildSanitizedBattery() {
  const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((it, idx) => ({
    id: it.id,
    arm: assignBatteryItemArm("tok_export", it.id),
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
    behavior: sanitizeBehavior(payload, COUNTER_INTUITION_BATTERY_V2),
    items,
  };
}

describe("splitBatteryDataProducts — scored ab_outcomes + forward outcomes + persona", () => {
  it("emits 4 ab_outcome blocks (scored) + 2 forward_outcome blocks (preference)", () => {
    const { behavior } = buildSanitizedBattery();
    const split = splitBatteryDataProducts(
      behavior,
      COUNTER_INTUITION_BATTERY_V2,
      ITEMS,
    );
    expect(split).not.toBeNull();
    if (!split) return;
    expect(split.abOutcomes).toHaveLength(4);
    expect(split.forwardOutcomes).toHaveLength(2);

    // Scored blocks: arm + non-null trueDirection + mechanism + bucket "scored".
    const abById = new Map(split.abOutcomes.map((o) => [o.itemId, o]));
    for (const id of SCORED_IDS) {
      const block = abById.get(id);
      const item = COUNTER_INTUITION_BATTERY_ITEMS_V1.find((i) => i.id === id)!;
      expect(block, `ab_outcome for ${id}`).toBeTruthy();
      expect(block!.kind).toBe("ab_outcome");
      expect(block!.bucket).toBe("scored");
      expect(block!.trueDirection).toBe(item.trueDirection);
      expect(block!.trueDirection).not.toBeNull();
      expect(block!.mechanism).toBe(item.mechanism);
      expect(block!.metric).toBe("conversion");
      expect(block!.primaryOutcome).toBe(`${id}.outcome`);
      expect(["control", "treatment"]).toContain(block!.arm);
      expect(typeof block!.outcome).toBe("boolean");
    }

    // Forward blocks: NO arm, NO trueDirection, mechanism "preference", bucket "forward".
    const fwdById = new Map(split.forwardOutcomes.map((o) => [o.itemId, o]));
    for (const id of FORWARD_IDS) {
      const block = fwdById.get(id);
      expect(block, `forward_outcome for ${id}`).toBeTruthy();
      expect(block!.kind).toBe("forward_outcome");
      expect(block!.bucket).toBe("forward");
      expect(block!.mechanism).toBe("preference");
      expect(block!.metric).toBe("conversion");
      // A forward block has no arm and no trueDirection at all.
      expect("arm" in (block as object)).toBe(false);
      expect("trueDirection" in (block as object)).toBe(false);
      expect(typeof block!.outcome).toBe("boolean");
    }
  });

  it("a forward preference item is NEVER emitted as an ab_outcome", () => {
    const { behavior } = buildSanitizedBattery();
    const split = splitBatteryDataProducts(
      behavior,
      COUNTER_INTUITION_BATTERY_V2,
      ITEMS,
    )!;
    const abIds = split.abOutcomes.map((o) => o.itemId);
    for (const id of FORWARD_IDS) expect(abIds).not.toContain(id);
  });

  it("the persona profile carries the 3 covariates and NOT any per-item field", () => {
    const { behavior } = buildSanitizedBattery();
    const split = splitBatteryDataProducts(
      behavior,
      COUNTER_INTUITION_BATTERY_V2,
      ITEMS,
    )!;
    expect(split.personaProfile.kind).toBe("persona_profile");
    expect(Object.keys(split.personaProfile.values).sort()).toEqual([
      "languagePreference",
      "riskAppetite",
      "shoppingFrequency",
    ]);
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
      COUNTER_INTUITION_BATTERY_V2,
      ITEMS,
    )!;
    expect(JSON.stringify(split)).not.toContain("free text that must never export");
  });

  it("returns null when no item descriptors are passed", () => {
    const { behavior } = buildSanitizedBattery();
    expect(
      splitBatteryDataProducts(behavior, COUNTER_INTUITION_BATTERY_V2, []),
    ).toBeNull();
  });
});

describe("buildSenuExportEnvelope — battery rows carry scored + forward blocks + sign-check label", () => {
  const SALT = "export-salt-battery";

  function batteryRow(participantId: string): RawEnvelopeRow {
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((it, idx) => ({
      id: it.id,
      arm: assignBatteryItemArm(`tok_${participantId}`, it.id),
      outcome: idx % 2 === 0,
    }));
    return {
      studyId: "study_battery",
      // #121: the per-participant id is REQUIRED — k-anonymity now counts distinct
      // participants, so each fixture row must carry its own id (omitting it made all
      // rows share one undefined-derived token ⇒ a 1-person cell ⇒ suppressed).
      participantId,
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
      behaviorSchemaId: COUNTER_INTUITION_BATTERY_V2.id,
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

  it("attaches persona + 4 ab_outcome + 2 forward_outcome to each surviving row", () => {
    const rows = Array.from({ length: 6 }, (_, i) => batteryRow(`b${i}`));
    const env = buildSenuExportEnvelope(rows, { exportSalt: SALT });
    expect(env.rows.length).toBeGreaterThan(0);
    for (const r of env.rows) {
      expect(r.personaProfile).toBeTruthy();
      expect(r.abOutcomes).toHaveLength(4);
      expect(r.forwardOutcomes).toHaveLength(2);
      // No single-outcome block on a battery row.
      expect(r.abOutcome).toBeUndefined();
      const byId = new Map(r.abOutcomes!.map((o) => [o.itemId, o]));
      for (const id of SCORED_IDS) {
        const item = COUNTER_INTUITION_BATTERY_ITEMS_V1.find((i) => i.id === id)!;
        expect(byId.get(id)!.trueDirection).toBe(item.trueDirection);
      }
    }
  });

  it("stamps the honest DIRECTIONAL-SIGN-CHECK label on the envelope meta", () => {
    const rows = Array.from({ length: 6 }, (_, i) => batteryRow(`m${i}`));
    const env = buildSenuExportEnvelope(rows, { exportSalt: SALT });
    expect(env.meta.battery).toEqual(BATTERY_EXPORT_LABEL);
    expect(env.meta.battery!.evidenceKind).toBe("directional_sign_check");
    expect(env.meta.battery!.notValidation).toBe(true);
  });

  it("does NOT stamp the battery label on a non-battery (Guess the Price) export", () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({
      studyId: "study_gtp",
      participantId: `g${i}`, // #121: distinct id per row (k-anon counts people)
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
    expect(env.meta.battery).toBeUndefined();
    for (const r of env.rows) {
      expect(r.abOutcome).toBeTruthy();
      expect(r.abOutcomes).toBeUndefined();
      expect(r.forwardOutcomes).toBeUndefined();
    }
  });

  it("a SUBSET battery row emits ONE block per PLAYED item only (no fabricated nulls)", () => {
    // Run only the first 2 scored items + 1 forward item.
    const subset = [
      COUNTER_INTUITION_BATTERY_ITEMS_V1.find((i) => i.id === "decoy_app_plan")!,
      COUNTER_INTUITION_BATTERY_ITEMS_V1.find((i) => i.id === "sunk_cost")!,
      COUNTER_INTUITION_BATTERY_ITEMS_V1.find((i) => i.id === "payout_format")!,
    ];
    const items = subset.map((it, idx) => ({
      id: it.id,
      arm: assignBatteryItemArm("tok_subset", it.id),
      outcome: idx % 2 === 0,
    }));
    const rows = Array.from({ length: 6 }, (_, i) => ({
      studyId: "study_battery_subset",
      participantId: `s${i}`, // #121: distinct id per row (k-anon counts people)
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
      behaviorSchemaId: COUNTER_INTUITION_BATTERY_V2.id,
      rawPayload: buildBatteryPayload({ persona: { risk_appetite: "low" }, items }),
    }));
    const env = buildSenuExportEnvelope(rows, { exportSalt: SALT });
    expect(env.rows.length).toBeGreaterThan(0);
    for (const r of env.rows) {
      // 2 scored played → 2 ab_outcomes; 1 forward played → 1 forward_outcome.
      expect(r.abOutcomes).toHaveLength(2);
      expect(r.forwardOutcomes).toHaveLength(1);
      expect(r.abOutcomes!.map((o) => o.itemId).sort()).toEqual(
        ["decoy_app_plan", "sunk_cost"].sort(),
      );
      expect(r.forwardOutcomes!.map((o) => o.itemId)).toEqual(["payout_format"]);
    }
  });

  it("LEGACY v1 rows still split into structured data products (codex P1 — no degrade to flat)", () => {
    // A completion recorded under the OLD schema id carries the ORIGINAL v1 item
    // paths. The frozen v1 catalog must still emit per-item ab_outcome blocks (not
    // drop them to a flat behavior block) now that the live items are v2.
    const v1ItemIds = [
      "decoy_app_plan",
      "choice_overload_biscuits",
      "zero_price_chocolate",
      "default_charity_addon",
      "payout_format_novel",
      "language_framing_novel",
    ];
    const rows = Array.from({ length: 6 }, (_, p) => ({
      studyId: "study_battery_v1",
      participantId: `v1_${p}`, // #121: distinct id per row (k-anon counts people)
      attemptId: `att_v1_${p}`,
      collegeType: "tier1",
      region: "chennai",
      ageYears: 22,
      arm: "battery",
      attentionPass: true,
      durationS: 120,
      tooFast: false,
      fraudKinds: [] as string[],
      verifiedAt: new Date("2026-06-21T12:00:00.000Z"),
      // The FROZEN legacy behavior schema id.
      behaviorSchemaId: "counter_intuition_battery.v1",
      rawPayload: {
        persona: {
          risk_appetite: "high",
          shopping_frequency: "often",
          language_preference: "tamil",
        },
        items: Object.fromEntries(
          v1ItemIds.map((id, idx) => [
            id,
            { arm: idx % 2 === 0 ? "control" : "treatment", outcome: idx % 2 === 0 },
          ]),
        ),
      },
    }));
    const env = buildSenuExportEnvelope(rows, { exportSalt: SALT });
    expect(env.rows.length).toBeGreaterThan(0);
    for (const r of env.rows) {
      expect(r.personaProfile).toBeTruthy();
      // All six legacy items were scored A/Bs ⇒ six ab_outcome blocks, no forwards.
      expect(r.abOutcomes).toHaveLength(6);
      expect(r.forwardOutcomes ?? []).toHaveLength(0);
      const byId = new Map(r.abOutcomes!.map((o) => [o.itemId, o]));
      // The frozen v1 directions are preserved (treatment_higher / control_higher /
      // two NOVEL nulls) — proving the legacy contract, not the v2 directions.
      expect(byId.get("decoy_app_plan")!.trueDirection).toBe("treatment_higher");
      expect(byId.get("choice_overload_biscuits")!.trueDirection).toBe("control_higher");
      // The two NOVEL v1 items had a null trueDirection (scored A/Bs with no prior).
      // The block carries `trueDirection: null` VERBATIM — the field is PRESENT with a
      // null value, NOT omitted — so downstream tells "novel/no prior" (null) apart
      // from "not a battery item" (field absent), preserving the v1 contract (codex P2).
      const novel = byId.get("payout_format_novel")!;
      expect("trueDirection" in novel).toBe(true);
      expect(novel.trueDirection).toBeNull();
      expect(byId.get("language_framing_novel")!.trueDirection).toBeNull();
    }
  });

  it("does NOT stamp meta.battery when k-anonymity suppresses every battery row (codex P3)", () => {
    // A single battery row in a unique demographic cell is suppressed by small-cell
    // k-anon (k=5) → no battery data product is emitted → the sign-check label must
    // NOT be stamped (it describes the EMITTED rows, not the suppressed inputs).
    const env = buildSenuExportEnvelope([batteryRow("solo")], {
      exportSalt: SALT,
      k: 5,
    });
    expect(env.rows).toHaveLength(0);
    expect(env.meta.battery).toBeUndefined();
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
    expect(split.abOutcome.bucket).toBeUndefined();
    expect(split.abOutcome.mechanism).toBeUndefined();
  });
});
