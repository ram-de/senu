import { describe, expect, it } from "vitest";
import type { RawPanelRow } from "@senu/core";
import {
  handlePanelExport,
  parseExportQuery,
  type ExportQuery,
} from "./handler.js";

const SALT = "test-salt";

function raw(id: string, over: Partial<RawPanelRow> = {}): RawPanelRow {
  return {
    participantId: id,
    studyId: "study_1",
    attemptId: `att_${id}`,
    collegeType: "tier1",
    region: "chennai",
    ageYears: 22,
    arm: "A",
    attentionPass: true,
    durationS: 90,
    tooFast: false,
    fraudKinds: [],
    verifiedAt: new Date("2026-06-21T12:00:00Z"),
    ...over,
  };
}

/** Five rows sharing a demographic cell so they survive default k=5. */
function survivors(): RawPanelRow[] {
  return Array.from({ length: 5 }, (_, i) => raw(`p${i}`));
}

const csvQuery: ExportQuery = { format: "csv", coarsen: "date" };
const jsonQuery: ExportQuery = { format: "json", coarsen: "date" };

describe("parseExportQuery", () => {
  it("defaults to csv + date when nothing is given", () => {
    const r = parseExportQuery(new URLSearchParams());
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.query).toEqual({ format: "csv", coarsen: "date", k: undefined });
  });
  it("accepts json + week + a k override", () => {
    const r = parseExportQuery(
      new URLSearchParams({ format: "json", coarsen: "week", k: "10" }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.query).toEqual({ format: "json", coarsen: "week", k: 10 });
  });
  it("rejects a bad format / coarsen / k", () => {
    expect(parseExportQuery(new URLSearchParams({ format: "xml" })).ok).toBe(
      false,
    );
    expect(parseExportQuery(new URLSearchParams({ coarsen: "hour" })).ok).toBe(
      false,
    );
    expect(parseExportQuery(new URLSearchParams({ k: "0" })).ok).toBe(false);
    expect(parseExportQuery(new URLSearchParams({ k: "1.5" })).ok).toBe(false);
  });
  it("rejects a k below the privacy floor (k can only be raised)", () => {
    // k=1..4 are below MINIMUM_SUPPRESSION_K (5) → rejected, not silently honored.
    expect(parseExportQuery(new URLSearchParams({ k: "1" })).ok).toBe(false);
    expect(parseExportQuery(new URLSearchParams({ k: "4" })).ok).toBe(false);
    // The floor itself + above are accepted.
    expect(parseExportQuery(new URLSearchParams({ k: "5" })).ok).toBe(true);
    expect(parseExportQuery(new URLSearchParams({ k: "10" })).ok).toBe(true);
  });
});

describe("handlePanelExport", () => {
  it("returns a CSV download with a filename + header", () => {
    const out = handlePanelExport("study_1", survivors(), SALT, csvQuery);
    expect(out.status).toBe(200);
    expect(out.contentType).toBe("text/csv; charset=utf-8");
    expect(out.filename).toMatch(/^senu-panel-.*\.csv$/);
    expect(out.body.split("\n")[0]).toContain("token");
    // 1 header + 5 data + trailing newline.
    expect(out.body.trimEnd().split("\n")).toHaveLength(6);
  });

  it("returns JSON with manifest + anonymized rows", () => {
    const out = handlePanelExport("study_1", survivors(), SALT, jsonQuery);
    expect(out.contentType).toBe("application/json; charset=utf-8");
    expect(out.filename).toBeUndefined();
    const parsed = JSON.parse(out.body);
    expect(parsed.ok).toBe(true);
    expect(parsed.studyId).toBe("study_1");
    expect(parsed.manifest.emittedRows).toBe(5);
    expect(parsed.rows).toHaveLength(5);
    expect(parsed.rows[0].token).toMatch(/^[0-9a-f]{64}$/);
  });

  it("never emits a raw participant id in CSV or JSON bodies", () => {
    const rows = survivors().map((r, i) =>
      raw(`pii-uuid-${i}`, { attemptId: r.attemptId }),
    );
    const csv = handlePanelExport("study_1", rows, SALT, csvQuery).body;
    const json = handlePanelExport("study_1", rows, SALT, jsonQuery).body;
    expect(csv).not.toMatch(/pii-uuid/);
    expect(json).not.toMatch(/pii-uuid/);
    expect(json).not.toContain('"participantId"');
  });

  it("applies small-cell suppression through the handler (sub-k dropped)", () => {
    const rows = [
      ...survivors(), // 5 → survive
      raw("lonely", { region: "rarestate" }), // singleton → suppressed
    ];
    const out = handlePanelExport("study_1", rows, SALT, jsonQuery);
    const parsed = JSON.parse(out.body);
    expect(parsed.manifest.emittedRows).toBe(5);
    // No SUPPRESSED row survives into the emitted data rows.
    expect(
      (parsed.rows as Array<{ region: string }>).some(
        (r) => r.region === "rarestate",
      ),
    ).toBe(false);
    // The CSV hand-off file (the actual dataset) never contains it at all.
    const csv = handlePanelExport("study_1", rows, SALT, csvQuery).body;
    expect(csv).not.toContain("rarestate");
    // The JSON manifest carries NO suppression statistic at all — no suppressed
    // bucket values, no raw count, not even a band (any of which, with the public
    // emittedRows, would leak the rare cell the suppression exists to hide).
    expect(parsed.manifest.suppressionBand).toBeUndefined();
    expect(parsed.manifest.suppressedRows).toBeUndefined();
    expect(parsed.manifest.suppressedCellCount).toBeUndefined();
    expect(parsed.manifest.suppressedCells).toBeUndefined();
    expect(out.body).not.toContain("rarestate");
  });

  it("honors a k override from the query", () => {
    const out = handlePanelExport("study_1", survivors(), SALT, {
      format: "json",
      coarsen: "date",
      k: 10,
    });
    const parsed = JSON.parse(out.body);
    expect(parsed.manifest.k).toBe(10);
    expect(parsed.manifest.emittedRows).toBe(0); // 5 < 10 → all suppressed
  });
});
