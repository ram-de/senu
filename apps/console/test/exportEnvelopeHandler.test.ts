import { describe, expect, it } from "vitest";
import type { RawEnvelopeRow } from "@senu/core";
import {
  handleEnvelopeExport,
  parseEnvelopeQuery,
} from "../app/api/operator/export/handler.js";

/**
 * The senu.export.v1 envelope export path (operator side). parseEnvelopeQuery
 * gates the `schema` param + the k privacy floor; handleEnvelopeExport runs the
 * pure build and must never leak rawPayload / free text into the response.
 */

const SALT = "test-export-salt";

function payload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    offer_amount: 40,
    accepted: true,
    rounds: [{}, {}, {}],
    choices: ["fair", "selfish"],
    rt_ms: 1200,
    explanation: "Priya told me to be fair",
    ...over,
  };
}

function row(
  over: Partial<RawEnvelopeRow> & { participantId: string },
): RawEnvelopeRow {
  return {
    studyId: "study_1",
    attemptId: `att_${over.participantId}`,
    collegeType: "tier1",
    region: "chennai",
    ageYears: null,
    arm: "A",
    attentionPass: true,
    durationS: 90,
    tooFast: false,
    fraudKinds: [],
    verifiedAt: new Date("2026-06-21T12:00:00Z"),
    behaviorSchemaId: "split_the_loot.v1",
    rawPayload: payload(),
    ...over,
  };
}

function cohort(n: number): RawEnvelopeRow[] {
  return Array.from({ length: n }, (_, i) => row({ participantId: `p${i}` }));
}

const qs = (s: string) => new URLSearchParams(s);

describe("parseEnvelopeQuery", () => {
  it("requires a schema param", () => {
    const r = parseEnvelopeQuery(qs(""));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/schema.*required/);
  });

  it("rejects an unknown behavior schema", () => {
    const r = parseEnvelopeQuery(qs("schema=ghost_task.v1"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/unknown behavior schema/);
  });

  it("accepts a registered schema and defaults coarsen=date", () => {
    const r = parseEnvelopeQuery(qs("schema=split_the_loot.v1"));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.query.schema).toBe("split_the_loot.v1");
      expect(r.query.coarsen).toBe("date");
      expect(r.query.k).toBeUndefined();
    }
  });

  it("enforces the k privacy floor (sub-floor rejected, raise allowed)", () => {
    expect(parseEnvelopeQuery(qs("schema=split_the_loot.v1&k=2")).ok).toBe(
      false,
    );
    const r = parseEnvelopeQuery(qs("schema=split_the_loot.v1&k=8"));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.query.k).toBe(8);
  });
});

describe("handleEnvelopeExport", () => {
  it("emits a senu.export.v1 JSON envelope with schema-validated behavior", () => {
    const out = handleEnvelopeExport("study_1", cohort(5), SALT, {
      schema: "split_the_loot.v1",
      coarsen: "date",
    });
    expect(out.status).toBe(200);
    expect(out.contentType).toMatch(/application\/json/);
    const body = JSON.parse(out.body);
    expect(body.ok).toBe(true);
    expect(body.envelope).toBe("senu.export.v1");
    expect(body.rows).toHaveLength(5);
    expect(body.rows[0].behavior.schema).toBe("split_the_loot.v1");
    expect(body.rows[0].behavior.values.offerAmount).toBe(40);
  });

  it("NEVER leaks rawPayload, free text, or raw ids into the response body", () => {
    const out = handleEnvelopeExport(
      "study_1",
      cohort(5).map((r) => ({
        ...r,
        rawPayload: payload({ secret_phone: "9876543210" }),
      })),
      SALT,
      { schema: "split_the_loot.v1", coarsen: "date" },
    );
    expect(out.body).not.toContain("Priya"); // free text
    expect(out.body).not.toContain("9876543210"); // undeclared key
    expect(out.body).not.toContain("att_p0"); // raw attempt id
    expect(out.body).not.toContain("rt_ms"); // raw payload key names
  });

  it("stamps the route's authoritative studyId (correct even for 0 rows)", () => {
    const out = handleEnvelopeExport("study_xyz", [], SALT, {
      schema: "split_the_loot.v1",
      coarsen: "date",
    });
    expect(out.envelope.meta.studyId).toBe("study_xyz");
    expect(out.envelope.rows).toHaveLength(0);
  });
});
