import { describe, expect, it } from "vitest";
import {
  resolveStudyUpdate,
  type StudyGateSnapshot,
  type UpdateStudyPatch,
} from "../src/repos/operatorRepo.js";

/**
 * The #68 integrity gate (`resolveStudyUpdate`) — the PURE core of the editable-
 * study / delete-if-empty feature, keyed on whether ANY completion exists:
 *   - 0 completions  → fully editable;
 *   - ≥1 completion  → FROZEN fields rejected, cap raise-only.
 * The Drizzle repo and the in-memory test fake both run this exact function, so
 * proving it here proves the gate end-to-end.
 */

const base: StudyGateSnapshot = {
  mode: "experiment",
  taskUrl: "https://decisionlab.click/split-the-loot",
  pricePaise: 3000n,
  bonusPaise: 2000n,
  armField: "arm",
  armValues: ["A", "B"],
  minTimeS: 60,
  targetCompletions: 100,
};

function ok(r: ReturnType<typeof resolveStudyUpdate>) {
  if (!r.ok) throw new Error(`expected ok, got refusal ${r.reason}`);
  return r;
}

describe("resolveStudyUpdate — 0 completions (fully editable)", () => {
  it("applies every field verbatim, including frozen ones", () => {
    const patch: UpdateStudyPatch = {
      name: "renamed",
      title: "New Title",
      mode: "data_collection",
      taskUrl: "https://decisionlab.click/new",
      pricePaise: 5000n,
      bonusPaise: 0n,
      armField: null,
      armValues: null,
      minTimeS: 90,
      targetCompletions: 250,
    };
    const r = ok(resolveStudyUpdate(base, patch, 0));
    expect(r.set).toEqual(patch);
  });

  it("lets the cap be lowered or cleared when no data exists", () => {
    expect(ok(resolveStudyUpdate(base, { targetCompletions: 10 }, 0)).set)
      .toEqual({ targetCompletions: 10 });
    expect(ok(resolveStudyUpdate(base, { targetCompletions: null }, 0)).set)
      .toEqual({ targetCompletions: null });
  });
});

describe("resolveStudyUpdate — ≥1 completion (locked down)", () => {
  it("allows cosmetic name/title edits", () => {
    const r = ok(resolveStudyUpdate(base, { name: "x", title: "y" }, 3));
    expect(r.set).toEqual({ name: "x", title: "y" });
  });

  it.each([
    ["mode", { mode: "data_collection" } as UpdateStudyPatch],
    ["taskUrl", { taskUrl: "https://decisionlab.click/other" }],
    ["pricePaise", { pricePaise: 9999n }],
    ["bonusPaise", { bonusPaise: 0n }],
    ["armField", { armField: "variant" }],
    ["armValues", { armValues: ["A", "B", "C"] }],
    ["minTimeS", { minTimeS: 30 }],
  ])("rejects a frozen-field change to %s", (_label, patch) => {
    const r = resolveStudyUpdate(base, patch, 5);
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("unreachable");
    expect(r.reason).toBe("frozen_field");
  });

  it("allows an idempotent same-value resend of a frozen field (no spurious reject)", () => {
    const r = ok(
      resolveStudyUpdate(
        base,
        {
          mode: "experiment",
          pricePaise: 3000n,
          armValues: ["A", "B"],
          name: "still editable",
        },
        5,
      ),
    );
    // Frozen no-ops are dropped from the write set; only name survives.
    expect(r.set).toEqual({ name: "still editable" });
  });

  it("allows raising the cap", () => {
    expect(ok(resolveStudyUpdate(base, { targetCompletions: 500 }, 100)).set)
      .toEqual({ targetCompletions: 500 });
  });

  it("allows null → a value (first cap on an uncapped study with data)", () => {
    const uncapped = { ...base, targetCompletions: null };
    expect(ok(resolveStudyUpdate(uncapped, { targetCompletions: 200 }, 50)).set)
      .toEqual({ targetCompletions: 200 });
  });

  it("rejects lowering the cap", () => {
    const r = resolveStudyUpdate(base, { targetCompletions: 50 }, 40);
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("unreachable");
    expect(r.reason).toBe("cap_below_completed");
  });

  it("rejects a cap below the completed count", () => {
    const r = resolveStudyUpdate(base, { targetCompletions: 30 }, 40);
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("unreachable");
    expect(r.reason).toBe("cap_below_completed");
  });

  it("rejects clearing a set cap (un-capping a study with data)", () => {
    const r = resolveStudyUpdate(base, { targetCompletions: null }, 10);
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("unreachable");
    expect(r.reason).toBe("cap_below_completed");
  });

  it("raising to exactly the completed count is allowed (= floor)", () => {
    const uncapped = { ...base, targetCompletions: null };
    expect(ok(resolveStudyUpdate(uncapped, { targetCompletions: 40 }, 40)).set)
      .toEqual({ targetCompletions: 40 });
  });
});

describe("resolveStudyUpdate — mode↔arm integrity (0-comp, codex P2)", () => {
  const dc: StudyGateSnapshot = {
    mode: "data_collection",
    taskUrl: "https://decisionlab.click/dc",
    pricePaise: 3000n,
    bonusPaise: 0n,
    armField: null,
    armValues: null,
    minTimeS: 60,
    targetCompletions: null,
  };

  it("rejects switching to experiment with NO arm contract", () => {
    const r = resolveStudyUpdate(dc, { mode: "experiment" }, 0);
    expect(r).toEqual({ ok: false, reason: "invalid_arms" });
  });

  it("rejects switching to experiment with fewer than two arm values", () => {
    const r = resolveStudyUpdate(
      dc,
      { mode: "experiment", armField: "variant", armValues: ["A"] },
      0,
    );
    expect(r).toEqual({ ok: false, reason: "invalid_arms" });
  });

  it("allows switching to experiment with a valid arm contract", () => {
    const patch: UpdateStudyPatch = {
      mode: "experiment",
      armField: "variant",
      armValues: ["A", "B"],
    };
    expect(ok(resolveStudyUpdate(dc, patch, 0)).set).toEqual(patch);
  });

  it("rejects narrowing an experiment's arm values below two", () => {
    // base is an experiment with arms ["A","B"]; drop to a single value.
    const r = resolveStudyUpdate(base, { armValues: ["only"] }, 0);
    expect(r).toEqual({ ok: false, reason: "invalid_arms" });
  });

  it("allows switching an experiment back to data_collection (arms moot)", () => {
    expect(ok(resolveStudyUpdate(base, { mode: "data_collection" }, 0)).set)
      .toEqual({ mode: "data_collection" });
  });

  it("a frozen mode change still loses to invalid_arms (mode frozen first)", () => {
    // ≥1 completion: a data_collection→experiment attempt is a FROZEN field
    // change, rejected before the arm check ever runs.
    const r = resolveStudyUpdate(dc, { mode: "experiment" }, 1);
    expect(r).toEqual({ ok: false, reason: "frozen_field" });
  });
});

describe("resolveStudyUpdate — in-flight attempts freeze terms (codex P1)", () => {
  const dc: StudyGateSnapshot = {
    mode: "data_collection",
    taskUrl: "https://decisionlab.click/dc",
    pricePaise: 3000n,
    bonusPaise: 0n,
    armField: null,
    armValues: null,
    minTimeS: 60,
    targetCompletions: null,
  };

  it("0 completions but a live attempt → a frozen-field change is refused", () => {
    const r = resolveStudyUpdate(dc, { pricePaise: 5000n }, 0, 1);
    expect(r).toEqual({ ok: false, reason: "frozen_field" });
  });

  it("a live attempt freezes the arm contract too", () => {
    const r = resolveStudyUpdate(base, { armValues: ["A", "B", "C"] }, 0, 2);
    expect(r).toEqual({ ok: false, reason: "frozen_field" });
  });

  it("name/title and a cap edit stay allowed while an attempt is in flight", () => {
    const r = ok(
      resolveStudyUpdate(dc, { title: "New", targetCompletions: 5 }, 0, 1),
    );
    expect(r.set).toEqual({ title: "New", targetCompletions: 5 });
  });

  it("no live attempts (default 0) keeps a 0-completion study fully editable", () => {
    expect(ok(resolveStudyUpdate(dc, { pricePaise: 5000n }, 0)).set).toEqual({
      pricePaise: 5000n,
    });
  });
})

describe("resolveStudyUpdate — cap floor includes live reservations (codex P2)", () => {
  const dc: StudyGateSnapshot = {
    mode: "data_collection",
    taskUrl: "https://decisionlab.click/dc",
    pricePaise: 3000n,
    bonusPaise: 0n,
    armField: null,
    armValues: null,
    minTimeS: 60,
    targetCompletions: 100,
  };

  it("0 completions but live reservations → cap can't drop below them", () => {
    // 3 live issued attempts hold 3 budget slots; a cap of 2 would oversell.
    const r = resolveStudyUpdate(dc, { targetCompletions: 2 }, 0, 3);
    expect(r).toEqual({ ok: false, reason: "cap_below_completed" });
  });

  it("a cap at/above the live reservation count is allowed", () => {
    expect(ok(resolveStudyUpdate(dc, { targetCompletions: 3 }, 0, 3)).set)
      .toEqual({ targetCompletions: 3 });
  });

  it("floor is completed + live combined", () => {
    // Use an UNCAPPED snapshot so the raise-only rule (next < prev) doesn't also
    // fire — isolate the floor: 4 completed + 2 live = 6 committed.
    const uncapped = { ...dc, targetCompletions: null };
    expect(resolveStudyUpdate(uncapped, { targetCompletions: 5 }, 4, 2)).toEqual(
      { ok: false, reason: "cap_below_completed" },
    );
    expect(ok(resolveStudyUpdate(uncapped, { targetCompletions: 6 }, 4, 2)).set)
      .toEqual({ targetCompletions: 6 });
  });

  it("uncapping (→ null) a 0-completion study is allowed despite live attempts", () => {
    // dc starts capped at 100; clearing it persists targetCompletions: null.
    expect(ok(resolveStudyUpdate(dc, { targetCompletions: null }, 0, 3)).set)
      .toEqual({ targetCompletions: null });
  });
})
