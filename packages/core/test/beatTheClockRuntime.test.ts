import { describe, expect, it } from "vitest";
import {
  assignBeatTheClockArm,
  beatTheClockSessionView,
  buildBeatTheClockPayload,
  buildDefaultBeatTheClockSpec,
  resolveBeatTheClockDeals,
  BEAT_THE_CLOCK_COMPREHENSION,
  BEAT_THE_CLOCK_PERSONA_ALLOW,
  BEAT_THE_CLOCK_PERSONA_ITEMS,
  BTC_DECOY_ID_PREFIX,
} from "../src/beatTheClockRuntime.js";
import {
  parseBeatTheClockSpec,
  BTC_DEFAULT_SESSION_DURATION_S,
  BTC_DEFAULT_MIN_PAISE,
  BTC_DEFAULT_MAX_PAISE,
  type BtcLever,
} from "../src/beatTheClock.js";
import {
  BEAT_THE_CLOCK_TEMPLATE_V1,
  BEAT_THE_CLOCK_DEALS_V2,
} from "../src/templates.js";

const POOL = BEAT_THE_CLOCK_DEALS_V2;

describe("beatTheClockRuntime — default fixture spec", () => {
  it("builds a template-valid BeatTheClockSpec", () => {
    const spec = buildDefaultBeatTheClockSpec();
    // The fixture must pass the SAME validator (incl. template envelope) a DB launch
    // (#115) will run — a fixture that can't parse can't drive the real runtime.
    expect(() =>
      parseBeatTheClockSpec(spec, BEAT_THE_CLOCK_TEMPLATE_V1),
    ).not.toThrow();
    expect(spec.arms.map((a) => a.name)).toEqual(["control", "treatment"]);
    // Experiment 2: the CONTINUOUS `earnedPaise` is the primary (not the ceilinged
    // `converted`); the treatment is the H2 loud timer.
    expect(spec.primaryOutcome).toBe("earnedPaise");
    const treatment = spec.arms.find((a) => a.role === "manipulation")!;
    expect(treatment.lever.timerStyle).toBe("loud");
  });

  it("persona item ids match the template covariates", () => {
    const offered = BEAT_THE_CLOCK_PERSONA_ITEMS.map((i) => i.id).sort();
    const covariates = [...BEAT_THE_CLOCK_TEMPLATE_V1.capabilities.covariates].sort();
    expect(offered).toEqual(covariates);
    for (const item of BEAT_THE_CLOCK_PERSONA_ITEMS) {
      expect(BEAT_THE_CLOCK_PERSONA_ALLOW[item.id]).toEqual(
        item.options.map((o) => o.value),
      );
    }
  });

  it("comprehension has a single correct value that is one of its options", () => {
    const values = BEAT_THE_CLOCK_COMPREHENSION.options.map((o) => o.value);
    expect(values).toContain(BEAT_THE_CLOCK_COMPREHENSION.correctValue);
  });
});

describe("beatTheClockRuntime — server-side deterministic arm assignment", () => {
  const spec = buildDefaultBeatTheClockSpec();

  it("is deterministic given the seed (same seed → same arm)", () => {
    expect(assignBeatTheClockArm(spec, "tok_abc").name).toBe(
      assignBeatTheClockArm(spec, "tok_abc").name,
    );
  });

  it("assigns one of the spec's arms with its role binding intact", () => {
    const arm = assignBeatTheClockArm(spec, "tok_xyz");
    expect(["control", "treatment"]).toContain(arm.name);
    expect(arm.role).toBe(arm.name === "control" ? "baseline" : "manipulation");
  });

  it("spreads roughly 50/50 across many seeds", () => {
    let treatment = 0;
    const n = 2000;
    for (let i = 0; i < n; i++) {
      if (assignBeatTheClockArm(spec, `tok_${i}`).name === "treatment") treatment++;
    }
    expect(treatment / n).toBeGreaterThan(0.4);
    expect(treatment / n).toBeLessThan(0.6);
  });
});

// The CRITICAL firewall property: the arm changes PRESENTATION only — never the
// deal SET or any deal's value/time. Across every lever, the multiset of
// {id → valuePaise, timeCostS} for the REAL pool deals is identical.
describe("beatTheClockRuntime — firewall: arm changes presentation, never values", () => {
  const neutral: BtcLever = { sortMode: "value", timerStyle: "calm" };
  const levers: Record<string, BtcLever> = {
    neutral,
    efficiency: { sortMode: "efficiency", timerStyle: "calm" },
    loudTimer: { sortMode: "value", timerStyle: "loud" },
    savings: { sortMode: "value", timerStyle: "calm", savingsFraming: true },
    badge: {
      sortMode: "value",
      timerStyle: "calm",
      urgencyBadge: { dealId: "data", label: { en: "Almost gone" } },
    },
    decoy: {
      sortMode: "value",
      timerStyle: "calm",
      decoy: { enabled: true, targetDealId: "combo" },
    },
  };

  /** A canonical map of REAL pool deals → their value+time, for value-firewall
   * comparison (excludes any injected decoy, which is presentation-only). */
  function realValueMap(lever: BtcLever): Record<string, string> {
    const out: Record<string, string> = {};
    for (const d of resolveBeatTheClockDeals(POOL, lever)) {
      if (d.id.startsWith(BTC_DECOY_ID_PREFIX)) continue;
      out[d.id] = `${d.valuePaise}/${d.timeCostS}`;
    }
    return out;
  }

  const baseline = realValueMap(neutral);

  for (const [name, lever] of Object.entries(levers)) {
    it(`lever "${name}" preserves the exact deal set + values/times`, () => {
      expect(realValueMap(lever)).toEqual(baseline);
    });
  }

  it("the CLAIMABLE (actionable) deal set is arm-invariant across every lever", () => {
    // The firewall: an arm may add an un-claimable decoy or re-order/decorate, but
    // the set of deals a participant can actually CLAIM (id → value/time) is the
    // same under every lever. This is the property the runtime guarantees.
    function claimableMap(lever: BtcLever): Record<string, string> {
      const out: Record<string, string> = {};
      for (const d of resolveBeatTheClockDeals(POOL, lever)) {
        if (!d.claimable) continue;
        out[d.id] = `${d.valuePaise}/${d.timeCostS}`;
      }
      return out;
    }
    for (const lever of Object.values(levers)) {
      expect(claimableMap(lever)).toEqual(claimableMap(neutral));
    }
  });

  it("the deal pool's source values are never mutated by rendering", () => {
    const before = POOL.map((d) => `${d.id}:${d.valuePaise}:${d.timeCostS}`);
    resolveBeatTheClockDeals(POOL, levers.decoy!);
    resolveBeatTheClockDeals(POOL, levers.badge!);
    const after = POOL.map((d) => `${d.id}:${d.valuePaise}:${d.timeCostS}`);
    expect(after).toEqual(before);
  });
});

describe("beatTheClockRuntime — lever presentation", () => {
  it("value sort orders by ₹ value descending", () => {
    const rows = resolveBeatTheClockDeals(POOL, {
      sortMode: "value",
      timerStyle: "calm",
    });
    const vals = rows.map((r) => r.valuePaise);
    expect([...vals].sort((a, b) => b - a)).toEqual(vals);
  });

  it("efficiency sort orders by ₹-per-second descending", () => {
    const rows = resolveBeatTheClockDeals(POOL, {
      sortMode: "efficiency",
      timerStyle: "calm",
    });
    const eff = rows.map((r) => r.valuePaise / r.timeCostS);
    for (let i = 1; i < eff.length; i++) {
      expect(eff[i - 1]!).toBeGreaterThanOrEqual(eff[i]!);
    }
    // Efficiency order differs from value order (a genuine re-sort).
    const valueOrder = resolveBeatTheClockDeals(POOL, {
      sortMode: "value",
      timerStyle: "calm",
    }).map((r) => r.id);
    expect(rows.map((r) => r.id)).not.toEqual(valueOrder);
  });

  it("urgency badge floats the named deal to the top and labels it", () => {
    const rows = resolveBeatTheClockDeals(POOL, {
      sortMode: "value",
      timerStyle: "calm",
      urgencyBadge: { dealId: "data", label: { en: "Almost gone" } },
    });
    expect(rows[0]!.id).toBe("data");
    expect(rows[0]!.badge).toBe("Almost gone");
    // No other deal carries the badge.
    expect(rows.filter((r) => r.badge !== null)).toHaveLength(1);
  });

  it("savings framing adds a pill to every card and nothing else", () => {
    const rows = resolveBeatTheClockDeals(POOL, {
      sortMode: "value",
      timerStyle: "calm",
      savingsFraming: true,
    });
    expect(rows.every((r) => r.savingsLabel !== null)).toBe(true);
    const without = resolveBeatTheClockDeals(POOL, {
      sortMode: "value",
      timerStyle: "calm",
    });
    expect(without.every((r) => r.savingsLabel === null)).toBe(true);
  });

  it("decoy injects a dominated sibling beside the target — same value, longer time", () => {
    const rows = resolveBeatTheClockDeals(POOL, {
      sortMode: "value",
      timerStyle: "calm",
      decoy: { enabled: true, targetDealId: "combo" },
    });
    const ti = rows.findIndex((r) => r.id === "combo");
    const decoy = rows[ti + 1]!;
    expect(decoy.isDecoy).toBe(true);
    expect(decoy.id).toBe(`${BTC_DECOY_ID_PREFIX}combo`);
    // Dominated: SAME value, strictly longer time.
    expect(decoy.valuePaise).toBe(rows[ti]!.valuePaise);
    expect(decoy.timeCostS).toBeGreaterThan(rows[ti]!.timeCostS);
    // The decoy is presentation-only — NOT claimable (the actionable set is
    // arm-invariant). Every real deal IS claimable.
    expect(decoy.claimable).toBe(false);
    expect(rows.filter((r) => !r.isDecoy).every((r) => r.claimable)).toBe(true);
    expect(rows[ti]!.isDecoyTarget).toBe(true);
    // Exactly one extra row vs no decoy.
    const baseline = resolveBeatTheClockDeals(POOL, {
      sortMode: "value",
      timerStyle: "calm",
    });
    expect(rows).toHaveLength(baseline.length + 1);
  });

  it("a no-op lever (disabled decoy / savingsFraming:false) renders the neutral feed", () => {
    const neutral = resolveBeatTheClockDeals(POOL, {
      sortMode: "value",
      timerStyle: "calm",
    });
    const noop = resolveBeatTheClockDeals(POOL, {
      sortMode: "value",
      timerStyle: "calm",
      savingsFraming: false,
      decoy: { enabled: false, targetDealId: "combo" },
    });
    expect(noop).toEqual(neutral);
  });

  it("resolves Tamil draft copy when present, falling back to en", () => {
    const en = resolveBeatTheClockDeals(POOL, {
      sortMode: "value",
      timerStyle: "calm",
    });
    const ta = resolveBeatTheClockDeals(
      POOL,
      { sortMode: "value", timerStyle: "calm" },
      "ta",
    );
    // The data pool ships ta drafts, so at least one name differs from en.
    expect(ta.map((r) => r.name)).not.toEqual(en.map((r) => r.name));
  });
});

describe("beatTheClockRuntime — session view (blinding)", () => {
  const spec = buildDefaultBeatTheClockSpec();

  it("exposes presentation but never the arm name/role", () => {
    const view = beatTheClockSessionView(spec, POOL, "tok_view");
    expect(view.sessionDurationS).toBe(BTC_DEFAULT_SESSION_DURATION_S);
    expect(view.payoutFloorPaise).toBe(BTC_DEFAULT_MIN_PAISE);
    expect(view.payoutCapPaise).toBe(BTC_DEFAULT_MAX_PAISE);
    expect(["calm", "loud"]).toContain(view.timerStyle);
    // The serialized view must contain no arm identity.
    const json = JSON.stringify(view);
    expect(json).not.toContain("control");
    expect(json).not.toContain("treatment");
    expect(json).not.toContain("baseline");
    expect(json).not.toContain("manipulation");
  });

  it("the treatment arm in the default spec only differs in timer style", () => {
    // Find a seed for each arm so we can compare their views' deal sets.
    let controlSeed = "";
    let treatmentSeed = "";
    for (let i = 0; i < 200 && (!controlSeed || !treatmentSeed); i++) {
      const arm = assignBeatTheClockArm(spec, `s${i}`);
      if (arm.name === "control") controlSeed ||= `s${i}`;
      else treatmentSeed ||= `s${i}`;
    }
    const c = beatTheClockSessionView(spec, POOL, controlSeed);
    const t = beatTheClockSessionView(spec, POOL, treatmentSeed);
    // Same deal set + values (firewall); only timer style differs.
    expect(t.deals.map((d) => `${d.id}:${d.valuePaise}:${d.timeCostS}`)).toEqual(
      c.deals.map((d) => `${d.id}:${d.valuePaise}:${d.timeCostS}`),
    );
    expect(c.timerStyle).toBe("calm");
    expect(t.timerStyle).toBe("loud");
  });
});

describe("beatTheClockRuntime — completion payload", () => {
  it("flat path: carries only persona + converted + arm (no claimedDealIds)", () => {
    const payload = buildBeatTheClockPayload({
      arm: "treatment",
      persona: { budgetPressure: "tight", shoppingStyle: "fast", riskAppetite: "bold" },
      converted: true,
    });
    expect(payload).toEqual({
      persona: { budgetPressure: "tight", shoppingStyle: "fast", riskAppetite: "bold" },
      converted: true,
      arm: "treatment",
    });
    // No claimedDealIds when omitted (back-compat with the flat path).
    expect(payload).not.toHaveProperty("claimedDealIds");
    // Explicitly NOT carrying the rich trace (order/timing — deferred to #114).
    expect(payload).not.toHaveProperty("claims");
    expect(payload).not.toHaveProperty("earnedPaise");
    expect(payload).not.toHaveProperty("deals");
  });

  it("choice-linked path (#113): carries the SORTED claimed deal ids (signed input)", () => {
    const payload = buildBeatTheClockPayload({
      arm: "control",
      persona: { budgetPressure: "ok", shoppingStyle: "compare", riskAppetite: "safe" },
      converted: true,
      claimedDealIds: ["mega", "data", "combo"],
    });
    // Sorted so the canonical checksum/signature is deterministic.
    expect(payload.claimedDealIds).toEqual(["combo", "data", "mega"]);
    expect(payload.arm).toBe("control"); // arm rides for export, NEVER a payout input
    expect(payload.converted).toBe(true);
    // The rich per-deal trace (order/timing) is still NOT in the signed payload.
    expect(payload).not.toHaveProperty("claims");
  });

  it("#114 audit path: carries the READ-ONLY payout audit block when supplied", () => {
    const payload = buildBeatTheClockPayload({
      arm: "treatment",
      persona: { budgetPressure: "tight", shoppingStyle: "fast", riskAppetite: "bold" },
      converted: true,
      claimedDealIds: ["data", "mega"],
      payout: {
        payoutPaise: 5500 as never,
        rawClaimedPaise: 5500,
        countedDealIds: ["mega", "data"],
        droppedDealIds: ["ghost", "combo"],
        countedTimeCostS: 240,
        flooredUp: false,
        cappedDown: false,
        sessionDurationS: 300,
      },
    });
    // ONLY the explicit, allowlisted audit fields ride — counted ids sorted, dropped
    // claims carried as a COUNT (never the raw rejected strings — codex HIGH).
    expect(payload.payout).toEqual({
      countedDealIds: ["data", "mega"],
      droppedDealCount: 2,
      rawClaimedPaise: 5500,
      payoutPaise: 5500,
      countedTimeCostS: 240,
      flooredUp: false,
      cappedDown: false,
      sessionDurationS: 300,
    });
    // EXPERIMENT 2: the primary outcomes are DERIVED SERVER-SIDE from the payout — the
    // continuous realized ₹ + the binary sign-companion (5500 ≥ ₹30 bar ⇒ true).
    expect(payload.earnedPaise).toBe(5500);
    expect(payload.earnedAboveBar).toBe(true);
  });

  it("Experiment 2: earnedAboveBar is FALSE below the bar (floor payout)", () => {
    const payload = buildBeatTheClockPayload({
      arm: "control",
      persona: { budgetPressure: "tight", shoppingStyle: "fast", riskAppetite: "bold" },
      converted: true,
      payout: {
        payoutPaise: 2000 as never, // the ₹20 floor — below the ₹30 bar
        rawClaimedPaise: 700,
        countedDealIds: ["quick"],
        droppedDealIds: [],
        countedTimeCostS: 8,
        flooredUp: true,
        cappedDown: false,
        sessionDurationS: 120,
      },
    });
    expect(payload.earnedPaise).toBe(2000);
    expect(payload.earnedAboveBar).toBe(false);
  });

  it("Experiment 2: a LEGACY `converted`-primary spec writes NO `earnedPaise` (export tracks the frozen spec, codex P2)", () => {
    // When the spec's frozen primary is the legacy `converted` (Experiment 1), the
    // payload must NOT carry `earnedPaise`/`earnedAboveBar` — so the export resolves
    // the outcome the spec actually declared (via the legacy fallback), never one it
    // didn't pre-register on. A continuous (or unthreaded) primary still emits them.
    const legacy = buildBeatTheClockPayload({
      arm: "treatment",
      persona: { budgetPressure: "tight", shoppingStyle: "fast", riskAppetite: "bold" },
      converted: true,
      primaryOutcome: "converted",
      payout: {
        payoutPaise: 5500 as never,
        rawClaimedPaise: 8000,
        countedDealIds: ["data", "mega"],
        droppedDealIds: [],
        countedTimeCostS: 30,
        flooredUp: false,
        cappedDown: true,
        sessionDurationS: 120,
      },
    });
    expect(legacy).not.toHaveProperty("earnedPaise");
    expect(legacy).not.toHaveProperty("earnedAboveBar");
    expect(legacy.converted).toBe(true); // the legacy outcome is still present
    // PROVENANCE: the row is STAMPED with the legacy primary so the export's fallback
    // can unambiguously resolve it (never on field presence — codex P2).
    expect(legacy.primaryOutcomeField).toBe("converted");
    // The continuous primary (explicit) DOES emit them.
    const continuous = buildBeatTheClockPayload({
      arm: "treatment",
      persona: { budgetPressure: "tight", shoppingStyle: "fast", riskAppetite: "bold" },
      converted: true,
      primaryOutcome: "earnedPaise",
      payout: {
        payoutPaise: 5500 as never,
        rawClaimedPaise: 8000,
        countedDealIds: ["data", "mega"],
        droppedDealIds: [],
        countedTimeCostS: 30,
        flooredUp: false,
        cappedDown: true,
        sessionDurationS: 120,
      },
    });
    expect(continuous.earnedPaise).toBe(5500);
    expect(continuous.earnedAboveBar).toBe(true);
    expect(continuous.primaryOutcomeField).toBe("earnedPaise");
  });

  it("#114 audit: dropped ids are reduced to a COUNT, never carried verbatim", () => {
    const payload = buildBeatTheClockPayload({
      arm: "treatment",
      persona: { budgetPressure: "tight", shoppingStyle: "fast", riskAppetite: "bold" },
      converted: true,
      payout: {
        payoutPaise: 2000 as never,
        rawClaimedPaise: 0,
        countedDealIds: [],
        // Identity-shaped strings a hostile client could POST as unknown claims.
        droppedDealIds: ["+919876543210", "cust_streamly"],
        countedTimeCostS: 0,
        flooredUp: true,
        cappedDown: false,
        sessionDurationS: 300,
      },
    });
    const audit = payload.payout as Record<string, unknown>;
    expect(audit).not.toHaveProperty("droppedDealIds");
    expect(audit.droppedDealCount).toBe(2);
    expect(JSON.stringify(payload)).not.toContain("+919876543210");
    expect(JSON.stringify(payload)).not.toContain("cust_streamly");
  });

  it("#114 audit path is OPT-IN: omitting `payout` leaves the flat shape unchanged", () => {
    const payload = buildBeatTheClockPayload({
      arm: "control",
      persona: { budgetPressure: "ok", shoppingStyle: "compare", riskAppetite: "safe" },
      converted: false,
    });
    expect(payload).not.toHaveProperty("payout");
  });
});
