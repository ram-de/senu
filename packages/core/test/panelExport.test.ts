import { describe, expect, it } from "vitest";
import {
  ageBand,
  buildPanelExport,
  coarsenToDate,
  coarsenToWeek,
  DEFAULT_SUPPRESSION_K,
  deriveAttemptRef,
  deriveExportToken,
  MINIMUM_SUPPRESSION_K,
  PANEL_CSV_COLUMNS,
  PANEL_EXPORT_VERSION,
  panelRowsToCsv,
  UNKNOWN_BUCKET,
  type RawPanelRow,
} from "../src/panelExport.js";

const SALT = "test-export-salt";

/** Build a raw row with sensible defaults; override per test. */
function raw(over: Partial<RawPanelRow> & { participantId: string }): RawPanelRow {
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
    ...over,
  };
}

/** N rows sharing one demographic combo (so the cell is >= k), distinct ids. */
function cohort(
  n: number,
  over: Partial<RawPanelRow> = {},
  idPrefix = "p",
): RawPanelRow[] {
  return Array.from({ length: n }, (_, i) =>
    raw({ participantId: `${idPrefix}${i}`, ...over }),
  );
}

describe("ageBand", () => {
  it("buckets ages into bands and never returns a raw age", () => {
    expect(ageBand(17)).toBe("<18");
    expect(ageBand(18)).toBe("18-20");
    expect(ageBand(20)).toBe("18-20");
    expect(ageBand(21)).toBe("21-24");
    expect(ageBand(24)).toBe("21-24");
    expect(ageBand(25)).toBe("25-29");
    expect(ageBand(30)).toBe("30+");
    expect(ageBand(99)).toBe("30+");
  });
  it("returns the unknown bucket for null / non-finite", () => {
    expect(ageBand(null)).toBe(UNKNOWN_BUCKET);
    expect(ageBand(Number.NaN)).toBe(UNKNOWN_BUCKET);
  });
});

describe("time coarsening", () => {
  it("coarsens to a UTC date (no time-of-day)", () => {
    expect(coarsenToDate(new Date("2026-06-21T23:59:59.999Z"))).toBe(
      "2026-06-21",
    );
  });
  it("coarsens to an ISO-week label", () => {
    // 2026-06-21 is a Sunday → ISO week 25 of 2026.
    expect(coarsenToWeek(new Date("2026-06-21T12:00:00Z"))).toBe("2026-W25");
    // ISO week-year edge: 2027-01-01 is a Friday → still 2026-W53.
    expect(coarsenToWeek(new Date("2027-01-01T00:00:00Z"))).toBe("2026-W53");
  });
});

describe("deriveExportToken (A7 pseudonym)", () => {
  it("is deterministic for the same id + salt", () => {
    expect(deriveExportToken("uuid-1", SALT)).toBe(
      deriveExportToken("uuid-1", SALT),
    );
  });
  it("is NOT the raw participant id and not obviously reversible", () => {
    const t = deriveExportToken("uuid-1", SALT);
    expect(t).not.toBe("uuid-1");
    expect(t).not.toContain("uuid-1");
    expect(t).toMatch(/^[0-9a-f]{64}$/); // 256-bit hex
  });
  it("differs per participant and per salt (non-joinable across exports)", () => {
    expect(deriveExportToken("uuid-1", SALT)).not.toBe(
      deriveExportToken("uuid-2", SALT),
    );
    expect(deriveExportToken("uuid-1", SALT)).not.toBe(
      deriveExportToken("uuid-1", "other-salt"),
    );
  });
});

describe("buildPanelExport — option validation", () => {
  it("requires a non-empty exportSalt", () => {
    expect(() => buildPanelExport([], { exportSalt: "" })).toThrow(/exportSalt/);
  });
  it("rejects a non-positive / non-integer k", () => {
    expect(() => buildPanelExport([], { exportSalt: SALT, k: 0 })).toThrow(/k/);
    expect(() =>
      buildPanelExport([], { exportSalt: SALT, k: 2.5 }),
    ).toThrow(/k/);
  });
  it("handles an empty study (no rows, nothing suppressed)", () => {
    const res = buildPanelExport([], { exportSalt: SALT });
    expect(res.rows).toEqual([]);
    expect(res.manifest.emittedRows).toBe(0);
    expect(res.manifest.k).toBe(DEFAULT_SUPPRESSION_K);
    expect(res.manifest.version).toBe(PANEL_EXPORT_VERSION);
  });
});

describe("buildPanelExport — small-cell suppression (the crux)", () => {
  it("drops a demographic cell BELOW k and keeps one AT k", () => {
    const rows = [
      // 5 in {tier1, chennai, 21-24} → survives (== default k=5).
      ...cohort(5, {}, "keep"),
      // 4 in {tier2, madurai, 21-24} → suppressed (< k).
      ...cohort(
        4,
        { collegeType: "tier2", region: "madurai" },
        "drop",
      ),
    ];
    const res = buildPanelExport(rows, { exportSalt: SALT });
    expect(res.manifest.emittedRows).toBe(5);
    // Every emitted row is from the surviving cell.
    expect(res.rows.every((r) => r.region === "chennai")).toBe(true);
    // The manifest emits NO suppression statistic at all — not a count, not even a
    // band: combined with the public emittedRows, ANY suppression statistic would
    // triangulate a small exact suppressed count + the rare-cell structure.
    const m = res.manifest as Record<string, unknown>;
    expect(m.suppressionBand).toBeUndefined();
    expect(m.suppressedRows).toBeUndefined();
    expect(m.suppressedCellCount).toBeUndefined();
    expect(m.suppressedCells).toBeUndefined();
  });

  it("at exactly k the cell passes; at k-1 it is suppressed (boundary)", () => {
    const atK = buildPanelExport(cohort(DEFAULT_SUPPRESSION_K), {
      exportSalt: SALT,
    });
    expect(atK.manifest.emittedRows).toBe(DEFAULT_SUPPRESSION_K);

    const belowK = buildPanelExport(cohort(DEFAULT_SUPPRESSION_K - 1), {
      exportSalt: SALT,
    });
    // All rows suppressed → empty release; the suppressed count is never emitted.
    expect(belowK.manifest.emittedRows).toBe(0);
    expect(belowK.rows).toHaveLength(0);
  });

  it("#121: k-anonymity counts DISTINCT participants, not rows — a single repeat participant cannot satisfy k alone", () => {
    // ONE participant contributes k completions to the same demographic cell (the
    // repeat-participant case). Row-counting would (wrongly) emit all k; distinct-
    // participant counting correctly sees a cell of size 1 < k and SUPPRESSES it.
    const sameSalt = SALT;
    const repeatRows: RawPanelRow[] = Array.from(
      { length: DEFAULT_SUPPRESSION_K },
      (_, i) =>
        raw({ participantId: "solo", attemptId: `att_solo_${i}`, region: "x" }),
    );
    const res = buildPanelExport(repeatRows, { exportSalt: sameSalt });
    expect(res.rows).toHaveLength(0);
    expect(res.manifest.emittedRows).toBe(0);
  });

  it("#121: a cell of k DISTINCT participants survives even if some of them repeat", () => {
    // k distinct people in the cell ⇒ the cell is k-anonymous; their repeat rows ride
    // along (the privacy unit is the person, and k distinct persons are present).
    const distinct: RawPanelRow[] = Array.from(
      { length: DEFAULT_SUPPRESSION_K },
      (_, i) => raw({ participantId: `pp${i}`, attemptId: `att_pp${i}` }),
    );
    // pp0 plays a second time (a repeat completion) in the SAME cell.
    distinct.push(raw({ participantId: "pp0", attemptId: "att_pp0_again" }));
    const res = buildPanelExport(distinct, { exportSalt: SALT });
    // k distinct participants ⇒ cell passes ⇒ all k+1 rows (incl. the repeat) emit.
    expect(res.rows).toHaveLength(DEFAULT_SUPPRESSION_K + 1);
  });

  it("respects a configured higher k", () => {
    // 6 identical rows survive at k=5 but are suppressed at k=10.
    const rows = cohort(6);
    expect(buildPanelExport(rows, { exportSalt: SALT, k: 5 }).rows).toHaveLength(
      6,
    );
    expect(buildPanelExport(rows, { exportSalt: SALT, k: 10 }).rows).toHaveLength(
      0,
    );
  });

  it("CLAMPS a sub-floor k UP to the minimum — k=1 cannot disable suppression", () => {
    // A caller-supplied k below the floor must NOT weaken the guarantee: k=1 is
    // clamped to MINIMUM_SUPPRESSION_K (build #9 codex CRITICAL). Singletons that
    // a true k=1 would emit are therefore suppressed.
    const rows = [
      raw({ participantId: "a", region: "x" }),
      raw({ participantId: "b", region: "y" }),
    ];
    const res = buildPanelExport(rows, { exportSalt: SALT, k: 1 });
    expect(res.manifest.k).toBe(MINIMUM_SUPPRESSION_K);
    expect(res.manifest.emittedRows).toBe(0); // both singletons dropped
    expect(res.rows).toHaveLength(0);
  });

  it("an all-suppressed export emits zero rows but a valid manifest", () => {
    // Three distinct singleton cells, default k=5 → all dropped.
    const rows = [
      raw({ participantId: "a", region: "r1" }),
      raw({ participantId: "b", region: "r2" }),
      raw({ participantId: "c", region: "r3" }),
    ];
    const res = buildPanelExport(rows, { exportSalt: SALT });
    expect(res.rows).toEqual([]);
    expect(res.manifest.emittedRows).toBe(0);
    expect(res.manifest.k).toBe(DEFAULT_SUPPRESSION_K);
  });

  it("emits NO suppression statistic in the manifest (count OR band)", () => {
    // A mix of surviving + suppressed rows. The manifest must carry only the
    // export PARAMETERS + the released-row count — never any function of the
    // suppressed/total counts (which, with the public emittedRows, would leak).
    const rows = [
      ...cohort(6, {}, "keep"),
      raw({ participantId: "lonely", region: "rare" }), // suppressed singleton
    ];
    const res = buildPanelExport(rows, { exportSalt: SALT });
    expect(res.manifest.emittedRows).toBe(6);
    expect(Object.keys(res.manifest).sort()).toEqual(
      ["emittedRows", "k", "timeCoarsening", "version"].sort(),
    );
  });

  it("buckets missing demographics to `unknown`, which is itself k-protected", () => {
    // 5 rows with null collegeType+region → one `unknown/unknown` cell, survives.
    const rows = cohort(5, { collegeType: null, region: null });
    const res = buildPanelExport(rows, { exportSalt: SALT });
    expect(res.manifest.emittedRows).toBe(5);
    expect(res.rows.every((r) => r.collegeType === UNKNOWN_BUCKET)).toBe(true);
    expect(res.rows.every((r) => r.region === UNKNOWN_BUCKET)).toBe(true);
  });

  it("arm does NOT split the k-anonymity cell (different arms, same demo, survive)", () => {
    // 3 arm-A + 2 arm-B, all same demographics → one cell of 5, all survive.
    const rows = [
      ...cohort(3, { arm: "A" }, "a"),
      ...cohort(2, { arm: "B" }, "b"),
    ];
    const res = buildPanelExport(rows, { exportSalt: SALT });
    expect(res.manifest.emittedRows).toBe(5);
    expect(res.rows.filter((r) => r.arm === "A")).toHaveLength(3);
    expect(res.rows.filter((r) => r.arm === "B")).toHaveLength(2);
  });
});

describe("deriveAttemptRef (per-task pseudonym, non-joinable across exports)", () => {
  it("is a keyed hash, never the raw attempt id", () => {
    const ref = deriveAttemptRef("att_123", SALT);
    expect(ref).toMatch(/^[0-9a-f]{64}$/);
    expect(ref).not.toBe("att_123");
    expect(ref).not.toContain("att_123");
  });
  it("is deterministic within an export but differs across export salts", () => {
    expect(deriveAttemptRef("att_1", SALT)).toBe(deriveAttemptRef("att_1", SALT));
    // A fresh per-run salt yields a fresh ref space → exports can't be joined on it.
    expect(deriveAttemptRef("att_1", SALT)).not.toBe(
      deriveAttemptRef("att_1", "other-run-salt"),
    );
  });
  it("is domain-separated from the participant token (same input ≠ same output)", () => {
    expect(deriveAttemptRef("x", SALT)).not.toBe(deriveExportToken("x", SALT));
  });
  it("the emitted attempt_ref is NOT the raw attempt id (no cross-export join key)", () => {
    const res = buildPanelExport(
      cohort(5, { attemptId: "RAW_ATTEMPT_ID" }),
      { exportSalt: SALT },
    );
    for (const r of res.rows) {
      expect(r.attemptRef).not.toBe("RAW_ATTEMPT_ID");
      expect(r.attemptRef).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe("buildPanelExport — anonymization + carried fields", () => {
  it("emits the pseudonymous token, never the participant id (no PII leak)", () => {
    const rows = cohort(5, {}, "secret-uuid-");
    const res = buildPanelExport(rows, { exportSalt: SALT });
    for (const r of res.rows) {
      expect(r.token).toMatch(/^[0-9a-f]{64}$/);
      // The token must not contain or equal any participant id.
      expect(r.token).not.toMatch(/secret-uuid/);
    }
    // Two tasks by the SAME participant share a token (groupable), but each task
    // gets its OWN distinct pseudonymized attempt ref. The cell needs k DISTINCT
    // participants to survive (#121: k-anon counts people, not rows), so dup + 4
    // distinct fillers = 5 distinct participants clears k=5; dup's two rows ride along.
    const same = buildPanelExport(
      [
        raw({ participantId: "dup", attemptId: "att1" }),
        raw({ participantId: "dup", attemptId: "att2" }),
        ...cohort(4, {}, "filler"),
      ],
      { exportSalt: SALT },
    );
    const dupToken = deriveExportToken("dup", SALT);
    const dupRows = same.rows.filter((r) => r.token === dupToken);
    expect(dupRows).toHaveLength(2);
    expect(dupRows[0]!.token).toBe(dupRows[1]!.token);
    // Distinct task refs (the two tasks are distinguishable within the export).
    expect(dupRows[0]!.attemptRef).not.toBe(dupRows[1]!.attemptRef);
  });

  it("the output row type carries NO raw-PII field (shape assertion)", () => {
    const res = buildPanelExport(cohort(5), { exportSalt: SALT });
    const row = res.rows[0]!;
    const keys = Object.keys(row).sort();
    expect(keys).toEqual(
      [
        "ageBand",
        "arm",
        "attemptRef",
        "attentionPass",
        "collegeType",
        "completedAt",
        "durationS",
        "fraudKinds",
        "hasFraudFlag",
        "region",
        "studyId",
        "token",
        "tooFast",
      ].sort(),
    );
    // Explicitly: none of the forbidden PII keys exist.
    for (const forbidden of [
      "participantId",
      "phone",
      "phoneHash",
      "upiVpaHash",
      "vpa",
      "ageYears",
      "college",
      "ip",
      "deviceFingerprint",
      "rawPayload",
    ]) {
      expect(keys).not.toContain(forbidden);
    }
  });

  it("carries arm + quality flags + coarsened time correctly", () => {
    const rows = cohort(5, {
      arm: "B",
      attentionPass: false,
      durationS: 12,
      tooFast: true,
      fraudKinds: ["velocity", "device_dup", "velocity"], // dup collapses
      verifiedAt: new Date("2026-06-21T08:00:00Z"),
    });
    const res = buildPanelExport(rows, {
      exportSalt: SALT,
      timeCoarsening: "date",
    });
    const r = res.rows[0]!;
    expect(r.arm).toBe("B");
    expect(r.attentionPass).toBe(false);
    expect(r.durationS).toBe(12);
    expect(r.tooFast).toBe(true);
    expect(r.hasFraudFlag).toBe(true);
    expect(r.fraudKinds).toEqual(["device_dup", "velocity"]); // distinct + sorted
    expect(r.completedAt).toBe("2026-06-21");
  });

  it("hasFraudFlag is false + empty kinds for a clean completion", () => {
    const res = buildPanelExport(cohort(5, { fraudKinds: [] }), {
      exportSalt: SALT,
    });
    expect(res.rows[0]!.hasFraudFlag).toBe(false);
    expect(res.rows[0]!.fraudKinds).toEqual([]);
  });

  it("null arm becomes the unknown bucket (data-collection study)", () => {
    const res = buildPanelExport(cohort(5, { arm: null }), { exportSalt: SALT });
    expect(res.rows.every((r) => r.arm === UNKNOWN_BUCKET)).toBe(true);
  });
});

describe("panelRowsToCsv", () => {
  it("emits a header + one line per row, no PII columns", () => {
    const res = buildPanelExport(cohort(5), { exportSalt: SALT });
    const csv = panelRowsToCsv(res.rows);
    const lines = csv.trimEnd().split("\n");
    expect(lines[0]).toBe(PANEL_CSV_COLUMNS.join(","));
    expect(lines).toHaveLength(1 + 5);
    // Header carries none of the forbidden PII column names.
    for (const forbidden of [
      "phone",
      "phone_hash",
      "vpa",
      "upi",
      "participant_id",
      "age_years",
      "ip",
      "device",
    ]) {
      expect(lines[0]).not.toContain(forbidden);
    }
  });

  it("escapes commas / quotes per RFC-4180", () => {
    // Force a value needing escape via a region with a comma.
    const rows = cohort(5, { region: 'Chennai, "TN"' });
    const res = buildPanelExport(rows, { exportSalt: SALT });
    const csv = panelRowsToCsv(res.rows);
    expect(csv).toContain('"Chennai, ""TN"""');
  });

  it("renders booleans and joins fraud kinds with ';'", () => {
    const rows = cohort(5, {
      attentionPass: false,
      tooFast: true,
      fraudKinds: ["too_fast", "velocity"],
    });
    const res = buildPanelExport(rows, { exportSalt: SALT });
    const csv = panelRowsToCsv(res.rows);
    const dataLine = csv.trimEnd().split("\n")[1]!;
    expect(dataLine).toContain("false"); // attention_pass
    expect(dataLine).toContain("true"); // too_fast
    expect(dataLine).toContain("too_fast;velocity");
  });

  it("ends with a trailing newline", () => {
    const res = buildPanelExport(cohort(5), { exportSalt: SALT });
    expect(panelRowsToCsv(res.rows).endsWith("\n")).toBe(true);
  });

  it("NEUTRALIZES CSV formula injection in participant-controlled values", () => {
    // A region/city beginning with a formula char must be prefixed with `'` so a
    // spreadsheet renders it as text, never executes it (build #9 codex MEDIUM).
    for (const evil of ["=cmd()", "+1+2", "-2+3", "@SUM(A1)"]) {
      const res = buildPanelExport(cohort(5, { region: evil }), {
        exportSalt: SALT,
      });
      const dataLine = panelRowsToCsv(res.rows).trimEnd().split("\n")[1]!;
      // The raw formula must NOT appear unguarded; the guarded `'`+value does.
      expect(dataLine).toContain(`'${evil}`);
      expect(dataLine).not.toContain(`,${evil},`);
    }
  });
});
