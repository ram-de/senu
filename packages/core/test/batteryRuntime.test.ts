import { describe, expect, it } from "vitest";
import {
  assignBatteryItemArm,
  shuffleBatteryItems,
  resolveBatteryViews,
  resolveBatteryItemView,
  batteryItemAllowedValues,
  batteryItemOutcome,
  buildBatteryPayload,
  buildDefaultBatterySpec,
  BATTERY_TOP_LEVEL_ARM,
  BATTERY_ARM_VALUES,
  BATTERY_OUTCOME_TRUE_VALUES,
  COUNTER_INTUITION_BATTERY_PERSONA_ITEMS,
  COUNTER_INTUITION_BATTERY_PERSONA_ALLOW,
  COUNTER_INTUITION_BATTERY_COMPREHENSION,
} from "../src/batteryRuntime.js";
import { parseBatterySpec, localized } from "../src/battery.js";
import type { BatteryAbItem } from "../src/battery.js";
import {
  COUNTER_INTUITION_BATTERY_TEMPLATE_V1,
  COUNTER_INTUITION_BATTERY_ITEMS_V1,
} from "../src/templates.js";
import { COUNTER_INTUITION_BATTERY_V2 } from "../src/exportEnvelope.js";
import { checksumPayload, signPayload, verifySignature } from "../src/crypto.js";

const ITEM_IDS = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) => i.id);

describe("batteryRuntime — default fixture spec", () => {
  it("builds a template-valid BatteryStudySpec (parses against the battery template)", () => {
    const spec = buildDefaultBatterySpec();
    // The fixture must pass the SAME validator (incl. template envelope) PR C will
    // run on DB specs — a fixture that can't parse can't drive the real runtime.
    expect(() =>
      parseBatterySpec(spec, {
        id: COUNTER_INTUITION_BATTERY_TEMPLATE_V1.id,
        behaviorSchemaId: COUNTER_INTUITION_BATTERY_TEMPLATE_V1.behaviorSchemaId,
        personaSchemaId: COUNTER_INTUITION_BATTERY_TEMPLATE_V1.personaSchemaId,
        capabilities: COUNTER_INTUITION_BATTERY_TEMPLATE_V1.capabilities,
      }),
    ).not.toThrow();
    expect(spec.items.map((i) => i.id)).toEqual(ITEM_IDS);
  });

  it("persona item ids + option values match the COUNTER_INTUITION_BATTERY_V2 covariate allow-lists", () => {
    // The runtime must only offer values the export schema accepts, else the
    // covariate is silently dropped at export. Cross-check field by field.
    const allowByPath = new Map(
      COUNTER_INTUITION_BATTERY_V2.fields
        .filter((f) => f.source.startsWith("persona."))
        .map((f) => [
          f.source.slice("persona.".length),
          "allow" in f ? f.allow : [],
        ]),
    );
    for (const item of COUNTER_INTUITION_BATTERY_PERSONA_ITEMS) {
      const allow = allowByPath.get(item.id);
      expect(allow, `schema has covariate ${item.id}`).toBeTruthy();
      const offered = item.options.map((o) => o.value);
      expect(offered).toEqual(allow);
      expect(COUNTER_INTUITION_BATTERY_PERSONA_ALLOW[item.id]).toEqual(offered);
    }
  });

  it("comprehension item has exactly one correct option present in its options", () => {
    const c = COUNTER_INTUITION_BATTERY_COMPREHENSION;
    expect(c.options.map((o) => o.value)).toContain(c.correctValue);
  });
});

describe("batteryRuntime — server-side, per-item deterministic arm assignment", () => {
  it("is deterministic given (seed, item id) — same inputs → same arm", () => {
    for (const id of ITEM_IDS) {
      const a = assignBatteryItemArm("tok_abc123", id);
      const b = assignBatteryItemArm("tok_abc123", id);
      expect(a).toBe(b);
      expect(["control", "treatment"]).toContain(a);
    }
  });

  it("randomizes items INDEPENDENTLY (a token does not assign every item the same arm)", () => {
    // Over many tokens, within a single token the 6 items are not perfectly
    // correlated — at least some tokens produce a mix of control + treatment.
    let mixed = 0;
    for (let i = 0; i < 200; i++) {
      const arms = new Set(
        ITEM_IDS.map((id) => assignBatteryItemArm(`tok_${i}`, id)),
      );
      if (arms.size === 2) mixed++;
    }
    // The overwhelming majority of tokens see both arms across the 6 items.
    expect(mixed).toBeGreaterThan(150);
  });

  it("honours the 50/50 allocation per item (~half control across many seeds)", () => {
    let control = 0;
    const N = 4000;
    for (let i = 0; i < N; i++) {
      if (assignBatteryItemArm(`seed_${i}`, "decoy_app_plan") === "control") {
        control++;
      }
    }
    const frac = control / N;
    expect(frac).toBeGreaterThan(0.45);
    expect(frac).toBeLessThan(0.55);
  });

  it("respects a skewed control weight (90% → mostly control)", () => {
    let control = 0;
    const N = 4000;
    for (let i = 0; i < N; i++) {
      if (assignBatteryItemArm(`s_${i}`, "decoy_app_plan", 0.9) === "control") {
        control++;
      }
    }
    expect(control / N).toBeGreaterThan(0.85);
  });
});

describe("batteryRuntime — per-participant item shuffle", () => {
  it("is deterministic given the seed (same token → same order)", () => {
    const a = shuffleBatteryItems(COUNTER_INTUITION_BATTERY_ITEMS_V1, "tok_x");
    const b = shuffleBatteryItems(COUNTER_INTUITION_BATTERY_ITEMS_V1, "tok_x");
    expect(a.map((i) => i.id)).toEqual(b.map((i) => i.id));
  });

  it("is a permutation (no items lost or duplicated)", () => {
    const out = shuffleBatteryItems(COUNTER_INTUITION_BATTERY_ITEMS_V1, "tok_y");
    expect(out.map((i) => i.id).sort()).toEqual([...ITEM_IDS].sort());
    expect(out).toHaveLength(ITEM_IDS.length);
  });

  it("differs across participants (not every token yields the canonical order)", () => {
    let reordered = 0;
    for (let i = 0; i < 100; i++) {
      const order = shuffleBatteryItems(
        COUNTER_INTUITION_BATTERY_ITEMS_V1,
        `tok_${i}`,
      ).map((it) => it.id);
      if (JSON.stringify(order) !== JSON.stringify(ITEM_IDS)) reordered++;
    }
    // With 6! orderings, almost every participant gets a non-identity permutation.
    expect(reordered).toBeGreaterThan(90);
  });
});

describe("batteryRuntime — resolved item views (arm-specific copy + choices)", () => {
  it("resolves bilingual copy to en (default) per arm; ta when requested", () => {
    // sunk_cost is the AB item whose COPY differs by arm (free vs paid ticket).
    const sunk = COUNTER_INTUITION_BATTERY_ITEMS_V1.find(
      (i) => i.id === "sunk_cost",
    ) as BatteryAbItem;
    expect(resolveBatteryItemView(sunk, "control").copy).toBe(
      localized(sunk.controlCopy, "en"),
    );
    expect(resolveBatteryItemView(sunk, "treatment").copy).toBe(
      localized(sunk.treatmentCopy, "en"),
    );
    // Tamil draft is resolved when lang="ta".
    expect(resolveBatteryItemView(sunk, "control", "ta").copy).toBe(
      localized(sunk.controlCopy, "ta"),
    );
  });

  it("the decoy item: control NEVER sees the treatment-only decoy choice", () => {
    const decoy = COUNTER_INTUITION_BATTERY_ITEMS_V1.find(
      (i) => i.id === "decoy_app_plan",
    )!;
    const controlValues = batteryItemAllowedValues(decoy, "control");
    const treatmentValues = batteryItemAllowedValues(decoy, "treatment");
    expect(controlValues).not.toContain("plan_299_1_5gb");
    expect(treatmentValues).toContain("plan_299_1_5gb");
  });

  it("resolveBatteryViews shuffles + resolves all 6 items", () => {
    const spec = buildDefaultBatterySpec();
    const views = resolveBatteryViews(spec, "tok_views");
    expect(views).toHaveLength(6);
    expect(views.map((v) => v.id).sort()).toEqual([...ITEM_IDS].sort());
    for (const v of views) expect(v.choices.length).toBeGreaterThanOrEqual(2);
  });
});

describe("batteryRuntime — outcome mapping", () => {
  it("maps each item's measured value to outcome=true, others to false", () => {
    for (const id of ITEM_IDS) {
      const trueValue = BATTERY_OUTCOME_TRUE_VALUES[id]!;
      expect(batteryItemOutcome(id, trueValue)).toBe(true);
      expect(batteryItemOutcome(id, "definitely_not_a_value")).toBe(false);
    }
  });
});

describe("batteryRuntime — completion payload + signing (verifies under verifySignature)", () => {
  it("buildBatteryPayload matches the export schema source paths", () => {
    const payload = buildBatteryPayload({
      persona: {
        risk_appetite: "high",
        shopping_frequency: "often",
        language_preference: "tamil",
      },
      items: [
        { id: "decoy_app_plan", arm: "treatment", outcome: true },
        { id: "sunk_cost", arm: "control", outcome: false },
      ],
      reason: "felt right",
    });
    expect(payload).toMatchObject({
      persona: {
        risk_appetite: "high",
        shopping_frequency: "often",
        language_preference: "tamil",
      },
      items: {
        decoy_app_plan: { arm: "treatment", outcome: true },
        sunk_cost: { arm: "control", outcome: false },
      },
      reason: "felt right",
    });
  });

  it("the per-item paths resolve under the export schema's getAtPath source paths", () => {
    // Each schema field `items.<id>.outcome` must find a value; SCORED (AB) items
    // also carry `items.<id>.arm`, FORWARD (preference) items do NOT (the v2 schema
    // declares no `<id>.arm` path for them). The builder STRIPS an arm for a known
    // preference id even though this caller maps every item through
    // `assignBatteryItemArm` (defense-in-depth — the payload contract holds).
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((it) => ({
      id: it.id,
      arm: assignBatteryItemArm("tok_seed", it.id),
      outcome: true,
    }));
    const payload = buildBatteryPayload({
      persona: { risk_appetite: "low" },
      items,
    }) as { items: Record<string, { arm?: string; outcome: boolean }> };
    for (const item of COUNTER_INTUITION_BATTERY_ITEMS_V1) {
      const block = payload.items[item.id];
      expect(block).toBeTruthy();
      expect(typeof block!.outcome).toBe("boolean");
      if (item.kind === "ab") {
        expect(["control", "treatment"]).toContain(block!.arm);
      } else {
        expect(block!.arm).toBeUndefined();
      }
    }
  });

  it("the top-level battery arm is the constant and is in BATTERY_ARM_VALUES", () => {
    expect(BATTERY_TOP_LEVEL_ARM).toBe("battery");
    expect(BATTERY_ARM_VALUES).toContain(BATTERY_TOP_LEVEL_ARM);
  });

  it("a built completion body's signature VERIFIES and checksum matches the canonical payload", () => {
    const secret = "battery-secret-xyz";
    const items = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((it) => ({
      id: it.id,
      arm: assignBatteryItemArm("tok_seed_1", it.id),
      outcome: false,
    }));
    const payload = buildBatteryPayload({
      persona: {
        risk_appetite: "medium",
        shopping_frequency: "sometimes",
        language_preference: "bilingual",
      },
      items,
    });
    const body = {
      attempt_id: "attempt_1",
      token: "tok_seed_1",
      arm: BATTERY_TOP_LEVEL_ARM,
      attention: true,
      duration_s: 90,
      payload_checksum: checksumPayload(payload),
      payload,
      nonce: "nonce-1",
    };
    expect(body.payload_checksum).toBe(checksumPayload(body.payload));
    const signature = signPayload(secret, body);
    expect(verifySignature(secret, body, signature)).toBe(true);
    // A tampered body (flip attention) must NOT verify.
    expect(
      verifySignature(secret, { ...body, attention: false }, signature),
    ).toBe(false);
  });
});
