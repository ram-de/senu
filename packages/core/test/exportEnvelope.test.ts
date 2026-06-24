import { describe, expect, it } from "vitest";
import {
  bucketLabel,
  buildSenuExportEnvelope,
  getBehaviorSchema,
  sanitizeBehavior,
  splitDataProducts,
  GUESS_THE_PRICE_V1,
  SENU_EXPORT_ENVELOPE_VERSION,
  SPLIT_THE_LOOT_V1,
  type BehaviorExportSchema,
  type RawEnvelopeRow,
} from "../src/exportEnvelope.js";

const SALT = "test-envelope-salt";

/** A Split-the-Loot-shaped raw payload (provisional source paths). */
function payload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    offer_amount: 40,
    accepted: true,
    rounds: [{}, {}, {}],
    choices: ["fair", "selfish", "fair"],
    rt_ms: 1200,
    explanation: "my roommate Priya told me to split it fairly",
    ...over,
  };
}

/** A raw envelope row with sensible defaults; override per test. */
function row(
  over: Partial<RawEnvelopeRow> & { participantId: string },
): RawEnvelopeRow {
  return {
    studyId: "study_1",
    attemptId: `att_${over.participantId}`,
    collegeType: "tier1",
    region: "chennai",
    ageYears: 22,
    arm: "A",
    attentionPass: true,
    durationS: 90,
    tooFast: false,
    fraudKinds: [],
    verifiedAt: new Date("2026-06-21T12:34:56.000Z"),
    behaviorSchemaId: SPLIT_THE_LOOT_V1.id,
    rawPayload: payload(),
    ...over,
  };
}

/** N rows sharing one demographic combo (cell >= k), distinct ids. */
function cohort(
  n: number,
  over: Partial<RawEnvelopeRow> = {},
  idPrefix = "p",
): RawEnvelopeRow[] {
  return Array.from({ length: n }, (_, i) =>
    row({ participantId: `${idPrefix}${i}`, ...over }),
  );
}

describe("bucketLabel", () => {
  const edges = [500, 1000, 1500, 2000];
  it("coarsens a number into an ascending-edge bucket, never the raw value", () => {
    expect(bucketLabel(300, edges)).toBe("<500");
    expect(bucketLabel(500, edges)).toBe("500-1000");
    expect(bucketLabel(1200, edges)).toBe("1000-1500");
    expect(bucketLabel(2500, edges)).toBe("2000+");
  });
  it("sorts edges defensively", () => {
    expect(bucketLabel(1200, [2000, 500, 1500, 1000])).toBe("1000-1500");
  });
});

describe("getBehaviorSchema", () => {
  it("resolves a registered task schema and rejects unknown ids", () => {
    expect(getBehaviorSchema("split_the_loot.v1")?.id).toBe("split_the_loot.v1");
    expect(getBehaviorSchema("does_not_exist.v1")).toBeUndefined();
  });
});

describe("sanitizeBehavior", () => {
  it("emits only declared+valid fields and the schema id", () => {
    const b = sanitizeBehavior(payload(), SPLIT_THE_LOOT_V1);
    expect(b.schema).toBe("split_the_loot.v1");
    expect(b.values).toEqual({
      offerAmount: 40,
      accepted: true,
      roundCount: 3,
      choiceSequence: ["fair", "selfish", "fair"],
      reactionTimeBucketMs: "1000-1500",
    });
  });

  it("EXCLUDES free text and records it as a redaction (never the content)", () => {
    const b = sanitizeBehavior(payload(), SPLIT_THE_LOOT_V1);
    expect(b.values).not.toHaveProperty("openExplanation");
    expect(b.redactions).toContainEqual({
      field: "openExplanation",
      reason: "free_text_excluded",
    });
    // The raw free text must not appear ANYWHERE in the sanitized block.
    expect(JSON.stringify(b)).not.toContain("Priya");
  });

  it("DROPS undeclared payload keys (allowlist, not denylist)", () => {
    const b = sanitizeBehavior(
      payload({ secret_phone: "9876543210", ip: "1.2.3.4" }),
      SPLIT_THE_LOOT_V1,
    );
    expect(JSON.stringify(b)).not.toContain("9876543210");
    expect(JSON.stringify(b)).not.toContain("1.2.3.4");
  });

  it("records a missing/invalid declared field as a redaction, not garbage", () => {
    const b = sanitizeBehavior(
      payload({ offer_amount: "not-a-number", accepted: undefined }),
      SPLIT_THE_LOOT_V1,
    );
    expect(b.values).not.toHaveProperty("offerAmount");
    expect(b.values).not.toHaveProperty("accepted");
    expect(b.redactions).toContainEqual({
      field: "offerAmount",
      reason: "invalid_or_missing",
    });
    expect(b.redactions).toContainEqual({
      field: "accepted",
      reason: "invalid_or_missing",
    });
  });

  it("drops an unlisted controlled string — no arbitrary string can leak (codex P1)", () => {
    const schema: BehaviorExportSchema = {
      id: "controlled.v1",
      fields: [
        { name: "verdict", source: "verdict", type: "string", allow: ["yes", "no"] },
      ],
    };
    const ok = sanitizeBehavior({ verdict: "yes" }, schema);
    expect(ok.values.verdict).toBe("yes");
    const leak = sanitizeBehavior(
      { verdict: "my number is 9876543210" },
      schema,
    );
    expect(leak.values).not.toHaveProperty("verdict");
    expect(JSON.stringify(leak)).not.toContain("9876543210");
    expect(leak.redactions).toContainEqual({
      field: "verdict",
      reason: "invalid_or_missing",
    });
  });

  it("redacts a numberBucket with an empty bucket list — never emits the raw number (codex P2)", () => {
    const schema: BehaviorExportSchema = {
      id: "bad_bucket.v1",
      fields: [
        { name: "latency", source: "rt_ms", type: "numberBucket", buckets: [] },
      ],
    };
    const b = sanitizeBehavior({ rt_ms: 1234 }, schema);
    expect(b.values).not.toHaveProperty("latency");
    expect(JSON.stringify(b)).not.toContain("1234");
    expect(b.redactions).toContainEqual({
      field: "latency",
      reason: "invalid_or_missing",
    });
  });

  it("filters non-allowed enum-array elements without dropping the row", () => {
    const b = sanitizeBehavior(
      payload({ choices: ["fair", "cheat", "selfish", 7] }),
      SPLIT_THE_LOOT_V1,
    );
    expect(b.values.choiceSequence).toEqual(["fair", "selfish"]);
  });
});

describe("buildSenuExportEnvelope", () => {
  it("stamps the envelope version + privacy posture, behavior is schema-validated", () => {
    const env = buildSenuExportEnvelope(cohort(5), { exportSalt: SALT });
    expect(env.envelope).toBe(SENU_EXPORT_ENVELOPE_VERSION);
    expect(env.meta.privacy.rawPayloadReleased).toBe(false);
    expect(env.meta.privacy.freeTextPolicy).toBe("exclude_raw");
    expect(env.meta.privacy.quasiIdentifiers).toEqual([
      "collegeType",
      "region",
      "ageBand",
    ]);
    expect(env.rows).toHaveLength(5);
    expect(env.rows[0].behavior.schema).toBe("split_the_loot.v1");
    expect(env.rows[0].behavior.values.offerAmount).toBe(40);
  });

  it("NEVER leaks rawPayload, free text, or raw ids into the envelope", () => {
    const env = buildSenuExportEnvelope(
      cohort(5, { rawPayload: payload({ secret_phone: "9876543210" }) }),
      { exportSalt: SALT },
    );
    const serialized = JSON.stringify(env);
    expect(serialized).not.toContain("Priya"); // free text
    expect(serialized).not.toContain("9876543210"); // undeclared key
    expect(serialized).not.toContain("att_p0"); // raw attempt id (only attemptRef)
    expect(serialized).not.toContain("rt_ms"); // raw payload key names
  });

  it("reuses k-anonymity verbatim: a sub-k demographic cell is suppressed", () => {
    // 5 in one cell (survives) + 2 in a distinct cell (suppressed < k=5).
    const rows = [
      ...cohort(5, { region: "chennai" }, "a"),
      ...cohort(2, { region: "madurai" }, "b"),
    ];
    const env = buildSenuExportEnvelope(rows, { exportSalt: SALT });
    expect(env.rows).toHaveLength(5);
    expect(env.rows.every((r) => r.demographics.region === "chennai")).toBe(
      true,
    );
    expect(env.meta.emittedRows).toBe(5);
  });

  it("attaches behavior to the correct surviving row by attemptRef", () => {
    const rows = cohort(5);
    rows[2].rawPayload = payload({ offer_amount: 10, accepted: false });
    const env = buildSenuExportEnvelope(rows, { exportSalt: SALT });
    const offers = env.rows.map((r) => r.behavior.values.offerAmount).sort();
    expect(offers).toEqual([10, 40, 40, 40, 40]);
    const low = env.rows.find((r) => r.behavior.values.offerAmount === 10);
    expect(low?.behavior.values.accepted).toBe(false);
  });

  it("throws on an unregistered behavior schema id (fail loud, never silent)", () => {
    const rows = cohort(5, { behaviorSchemaId: "ghost_task.v1" });
    expect(() => buildSenuExportEnvelope(rows, { exportSalt: SALT })).toThrow(
      /no registered behavior schema/,
    );
  });

  it("supports a custom registry (future DB-backed schemas)", () => {
    const custom: BehaviorExportSchema = {
      id: "custom_task.v1",
      fields: [{ name: "score", source: "score", type: "number" }],
    };
    const registry = new Map([[custom.id, custom]]);
    const rows = cohort(5, {
      behaviorSchemaId: custom.id,
      rawPayload: { score: 18 },
    });
    const env = buildSenuExportEnvelope(rows, { exportSalt: SALT, registry });
    expect(env.rows[0].behavior.schema).toBe("custom_task.v1");
    expect(env.rows[0].behavior.values.score).toBe(18);
  });

  it("inherits the k floor — a ?k=1 cannot weaken suppression", () => {
    const rows = [
      ...cohort(5, { region: "chennai" }, "a"),
      ...cohort(2, { region: "madurai" }, "b"),
    ];
    // k=1 requested, but buildPanelExport clamps UP to the minimum floor (5).
    const env = buildSenuExportEnvelope(rows, { exportSalt: SALT, k: 1 });
    expect(env.meta.k).toBe(5);
    expect(env.rows).toHaveLength(5);
  });
});

// ---------------------------------------------------------------------------
// DUAL DATA PRODUCTS (epic #87, build 5/5) — persona profile vs A/B outcome
// ---------------------------------------------------------------------------

/** A Guess-the-Price-shaped raw payload (persona block + arm + bought outcome). */
function gtpPayload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    persona: {
      price_sensitivity: "high",
      category_familiarity: "familiar",
      bid_direction: "over",
    },
    arm: "urgent",
    bought: true,
    reason: "felt like a deal — Priya said buy it",
    ...over,
  };
}

function gtpCohort(n: number, over: Partial<RawEnvelopeRow> = {}): RawEnvelopeRow[] {
  return Array.from({ length: n }, (_, i) =>
    row({
      participantId: `g${i}`,
      behaviorSchemaId: GUESS_THE_PRICE_V1.id,
      arm: "urgent",
      rawPayload: gtpPayload(),
      ...over,
    }),
  );
}

describe("splitDataProducts (dual data product split)", () => {
  it("partitions persona profile vs A/B outcome, distinctly labelled", () => {
    const behavior = sanitizeBehavior(gtpPayload(), GUESS_THE_PRICE_V1);
    const split = splitDataProducts(behavior, GUESS_THE_PRICE_V1);
    expect(split).not.toBeNull();
    if (!split) throw new Error("unreachable");

    // (a) PERSONA PROFILE — the pre-trial covariates, labelled distinctly.
    expect(split.personaProfile.kind).toBe("persona_profile");
    expect(split.personaProfile.values).toEqual({
      priceSensitivity: "high",
      categoryFamiliarity: "familiar",
      bidDirection: "over",
    });
    // The persona block carries NEITHER the arm NOR the outcome.
    expect(split.personaProfile.values).not.toHaveProperty("bought");
    expect(split.personaProfile.values).not.toHaveProperty("arm");

    // (b) A/B OUTCOME — the arm + the FROZEN primary outcome, distinctly labelled.
    expect(split.abOutcome.kind).toBe("ab_outcome");
    expect(split.abOutcome.primaryOutcome).toBe("bought");
    expect(split.abOutcome.arm).toBe("urgent");
    expect(split.abOutcome.outcome).toBe(true);
    // …and it carries no persona covariate.
    expect(split.abOutcome).not.toHaveProperty("priceSensitivity");
  });

  it("carries the template metric VERBATIM — never session_persistence→retention", () => {
    // The GTP template metric is `conversion`; the rule under test is structural —
    // the metric is copied through unchanged, so a session_persistence schema would
    // export `session_persistence`, never the (different) `retention` outcome.
    const split = splitDataProducts(
      sanitizeBehavior(gtpPayload(), GUESS_THE_PRICE_V1),
      GUESS_THE_PRICE_V1,
    );
    expect(split?.abOutcome.metric).toBe("conversion");
    expect(split?.abOutcome.metric).not.toBe("retention");

    // A synthetic session-persistence schema: its metric must survive the split
    // VERBATIM (the bug this guards is folding it into `retention`).
    const sessionSchema: BehaviorExportSchema = {
      id: "session_game.v1",
      fields: [
        { name: "returned", source: "returned", type: "boolean" },
        { name: "arm", source: "arm", type: "string", allow: ["calm", "urgent"] },
      ],
      dataProducts: {
        personaProfile: [],
        abOutcome: {
          metric: "session_persistence",
          primaryOutcome: "returned",
          armField: "arm",
        },
      },
    };
    const s = splitDataProducts(
      sanitizeBehavior({ returned: true, arm: "calm" }, sessionSchema),
      sessionSchema,
    );
    expect(s?.abOutcome.metric).toBe("session_persistence");
    expect(s?.abOutcome.metric).not.toBe("retention");
  });

  it("returns null for a schema with no dual-product split (Split the Loot)", () => {
    const behavior = sanitizeBehavior(payload(), SPLIT_THE_LOOT_V1);
    expect(splitDataProducts(behavior, SPLIT_THE_LOOT_V1)).toBeNull();
  });

  it("a dropped/absent outcome reads as null, never fabricated", () => {
    // `bought` absent → sanitized away → the A/B outcome value is null.
    const behavior = sanitizeBehavior(
      gtpPayload({ bought: undefined }),
      GUESS_THE_PRICE_V1,
    );
    const split = splitDataProducts(behavior, GUESS_THE_PRICE_V1);
    expect(split?.abOutcome.outcome).toBeNull();
  });
});

describe("buildSenuExportEnvelope — dual data products on each row", () => {
  it("attaches labelled personaProfile + abOutcome blocks for a GTP study", () => {
    const env = buildSenuExportEnvelope(gtpCohort(5), { exportSalt: SALT });
    expect(env.rows).toHaveLength(5);
    const r = env.rows[0]!;
    // Both products present + distinctly labelled.
    expect(r.personaProfile?.kind).toBe("persona_profile");
    expect(r.abOutcome?.kind).toBe("ab_outcome");
    expect(r.personaProfile?.values.priceSensitivity).toBe("high");
    expect(r.abOutcome?.metric).toBe("conversion");
    expect(r.abOutcome?.primaryOutcome).toBe("bought");
    expect(r.abOutcome?.arm).toBe("urgent");
    expect(r.abOutcome?.outcome).toBe(true);
    // The flat behavior block still exists (back-compat).
    expect(r.behavior.schema).toBe("guess_the_price.v1");
    // Free text + raw payload keys never leak through either product.
    const serialized = JSON.stringify(r);
    expect(serialized).not.toContain("Priya");
    expect(serialized).not.toContain("price_sensitivity"); // raw payload key
  });

  it("omits the dual blocks for a task with no split (Split the Loot)", () => {
    const env = buildSenuExportEnvelope(cohort(5), { exportSalt: SALT });
    expect(env.rows[0]!.personaProfile).toBeUndefined();
    expect(env.rows[0]!.abOutcome).toBeUndefined();
    // …but the flat behavior block is still present.
    expect(env.rows[0]!.behavior.schema).toBe("split_the_loot.v1");
  });
});
