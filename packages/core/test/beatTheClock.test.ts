import { describe, expect, it } from "vitest";
import {
  parseBeatTheClockSpec,
  safeParseBeatTheClockSpec,
  BeatTheClockSpecError,
  effectiveLever,
  BTC_NEUTRAL_LEVER,
  BTC_DEFAULT_SESSION_DURATION_S,
  BTC_DEFAULT_MIN_PAISE,
  BTC_DEFAULT_MAX_PAISE,
  BTC_MAX_PAYOUT_CEILING_PAISE,
  type BeatTheClockSpec,
} from "../src/beatTheClock.js";
import {
  BEAT_THE_CLOCK_TEMPLATE_V1,
  BEAT_THE_CLOCK_DEALS_V1,
} from "../src/templates.js";

/** A minimal valid spec the tests mutate. Two-arm A/B: control (neutral lever) vs
 * treatment (efficiency sort + loud timer). Powered for a generous MDE so the
 * planned n clears the gate when needed. */
function validSpec(): BeatTheClockSpec {
  return {
    templateId: "beat_the_clock.v1",
    arms: [
      { name: "control", role: "baseline", lever: { ...BTC_NEUTRAL_LEVER } },
      {
        name: "treatment",
        role: "manipulation",
        lever: { sortMode: "efficiency", timerStyle: "loud" },
      },
    ],
    personaSchema: "beat_the_clock.persona.v1",
    behaviorSchema: "beat_the_clock.v1",
    sessionDurationS: BTC_DEFAULT_SESSION_DURATION_S,
    payoutBounds: { minPaise: BTC_DEFAULT_MIN_PAISE, maxPaise: BTC_DEFAULT_MAX_PAISE },
    randomization: { blockSize: 2, allocation: [0.5, 0.5] },
    power: { mde: 0.1, n: 1000, alpha: 0.05 },
    primaryOutcome: "converted",
  };
}

describe("parseBeatTheClockSpec — structure", () => {
  it("accepts a well-formed spec (no template)", () => {
    const spec = parseBeatTheClockSpec(validSpec());
    expect(spec.templateId).toBe("beat_the_clock.v1");
    expect(spec.sessionDurationS).toBe(BTC_DEFAULT_SESSION_DURATION_S);
    expect(spec.payoutBounds).toEqual({ minPaise: 2000, maxPaise: 6000 });
  });

  it("accepts a well-formed spec against the template envelope", () => {
    const spec = parseBeatTheClockSpec(validSpec(), BEAT_THE_CLOCK_TEMPLATE_V1);
    expect(spec.arms).toHaveLength(2);
  });

  it("rejects a non-object", () => {
    expect(() => parseBeatTheClockSpec(null)).toThrow(BeatTheClockSpecError);
    expect(() => parseBeatTheClockSpec(42)).toThrow(BeatTheClockSpecError);
  });

  it("rejects a missing required field", () => {
    const s = validSpec() as Record<string, unknown>;
    delete s.payoutBounds;
    const r = safeParseBeatTheClockSpec(s);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.includes("payoutBounds"))).toBe(true);
  });

  it("rejects a fractional / negative paise value", () => {
    const s = validSpec();
    s.payoutBounds.minPaise = 20.5;
    expect(safeParseBeatTheClockSpec(s).ok).toBe(false);
    const s2 = validSpec();
    s2.payoutBounds.maxPaise = -1;
    expect(safeParseBeatTheClockSpec(s2).ok).toBe(false);
  });

  it("rejects an over-long session duration", () => {
    const s = validSpec();
    s.sessionDurationS = 999999;
    expect(safeParseBeatTheClockSpec(s).ok).toBe(false);
  });

  it("rejects an unknown sortMode / timerStyle (closed enums)", () => {
    const s = validSpec();
    (s.arms[1]!.lever as Record<string, unknown>).sortMode = "random";
    expect(safeParseBeatTheClockSpec(s).ok).toBe(false);
    const s2 = validSpec();
    (s2.arms[1]!.lever as Record<string, unknown>).timerStyle = "blinking";
    expect(safeParseBeatTheClockSpec(s2).ok).toBe(false);
  });
});

describe("parseBeatTheClockSpec — design rules", () => {
  it("rejects an all-baseline spec (no contrast)", () => {
    const s = validSpec();
    s.arms[1]!.role = "baseline";
    s.arms[1]!.name = "control2";
    const r = safeParseBeatTheClockSpec(s);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.includes("manipulation"))).toBe(true);
  });

  it("rejects an all-manipulation spec (no baseline)", () => {
    const s = validSpec();
    s.arms[0]!.role = "manipulation";
    s.arms[0]!.name = "treatment2";
    const r = safeParseBeatTheClockSpec(s);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.includes("baseline"))).toBe(true);
  });

  it("rejects min >= max payout bounds", () => {
    const s = validSpec();
    s.payoutBounds = { minPaise: 6000, maxPaise: 6000 };
    const r = safeParseBeatTheClockSpec(s);
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.issues.some((i) => i.includes("strictly less than"))).toBe(true);
  });

  it("rejects a payout cap above the sane ceiling", () => {
    const s = validSpec();
    s.payoutBounds = { minPaise: 2000, maxPaise: BTC_MAX_PAYOUT_CEILING_PAISE + 1 };
    const r = safeParseBeatTheClockSpec(s);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.includes("sane ceiling"))).toBe(true);
  });

  it("rejects allocation length mismatch", () => {
    const s = validSpec();
    s.randomization.allocation = [1];
    expect(safeParseBeatTheClockSpec(s).ok).toBe(false);
  });

  it("rejects allocation not summing to 1", () => {
    const s = validSpec();
    s.randomization.allocation = [0.5, 0.4];
    const r = safeParseBeatTheClockSpec(s);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.includes("sum to 1"))).toBe(true);
  });

  it("rejects a fixed-block-unrealizable allocation", () => {
    const s = validSpec();
    // blockSize 3 with [0.5,0.5] → 1.5 per arm (not whole).
    s.randomization = { blockSize: 3, allocation: [0.5, 0.5] };
    expect(safeParseBeatTheClockSpec(s).ok).toBe(false);
  });
});

describe("parseBeatTheClockSpec — template envelope", () => {
  it("rejects a templateId mismatch", () => {
    const s = validSpec();
    s.templateId = "guess_the_price.v1";
    const r = safeParseBeatTheClockSpec(s, BEAT_THE_CLOCK_TEMPLATE_V1);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.includes("does not match"))).toBe(true);
  });

  it("rejects an off-list arm name (would be dropped at export)", () => {
    const s = validSpec();
    s.arms[0]!.name = "calm";
    const r = safeParseBeatTheClockSpec(s, BEAT_THE_CLOCK_TEMPLATE_V1);
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.issues.some((i) => i.includes("not a supported arm"))).toBe(true);
  });

  it("rejects a swapped arm role (would invert the contrast)", () => {
    const s = validSpec();
    s.arms[0]!.role = "manipulation";
    s.arms[1]!.role = "baseline";
    const r = safeParseBeatTheClockSpec(s, BEAT_THE_CLOCK_TEMPLATE_V1);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.includes("must have role"))).toBe(true);
  });

  it("rejects a primaryOutcome that is not a template measure", () => {
    const s = validSpec();
    s.primaryOutcome = "budgetPressure"; // a covariate, not a measure
    const r = safeParseBeatTheClockSpec(s, BEAT_THE_CLOCK_TEMPLATE_V1);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.includes("is not a measure"))).toBe(true);
  });

  it("rejects an urgencyBadge dealId not in the pool", () => {
    const s = validSpec();
    s.arms[1]!.lever.urgencyBadge = {
      dealId: "not_a_real_deal",
      label: { en: "🔥 Almost gone" },
    };
    const r = safeParseBeatTheClockSpec(s, BEAT_THE_CLOCK_TEMPLATE_V1);
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.issues.some((i) => i.includes("is not a deal in template"))).toBe(true);
  });

  it("rejects an enabled decoy targetDealId not in the pool", () => {
    const s = validSpec();
    s.arms[1]!.lever.decoy = { enabled: true, targetDealId: "ghost" };
    const r = safeParseBeatTheClockSpec(s, BEAT_THE_CLOCK_TEMPLATE_V1);
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.issues.some((i) => i.includes("is not a deal in template"))).toBe(true);
  });

  it("accepts levers that reference real pool deals", () => {
    const s = validSpec();
    s.arms[1]!.lever = {
      sortMode: "value",
      timerStyle: "loud",
      savingsFraming: true,
      urgencyBadge: { dealId: "data", label: { en: "🔥 Almost gone" } },
      decoy: { enabled: true, targetDealId: "combo" },
    };
    expect(safeParseBeatTheClockSpec(s, BEAT_THE_CLOCK_TEMPLATE_V1).ok).toBe(true);
  });

  it("ignores a disabled decoy with a ghost target (no manipulation active)", () => {
    const s = validSpec();
    s.arms[1]!.lever.decoy = { enabled: false, targetDealId: "ghost" };
    // disabled decoy → not validated against the pool
    expect(safeParseBeatTheClockSpec(s, BEAT_THE_CLOCK_TEMPLATE_V1).ok).toBe(true);
  });
});

describe("effectiveLever — no-op normalization (the manipulation-check basis)", () => {
  it("drops savingsFraming:false, a disabled decoy, and an absent badge", () => {
    const neutral = effectiveLever({ ...BTC_NEUTRAL_LEVER });
    const noop = effectiveLever({
      sortMode: "value",
      timerStyle: "calm",
      savingsFraming: false,
      decoy: { enabled: false, targetDealId: "combo" },
    });
    // A treatment lever full of no-op fields is the SAME effective presentation as
    // the neutral baseline (codex P1: this is what blocks a fake manipulation).
    expect(noop).toEqual(neutral);
  });

  it("keeps an active lever delta", () => {
    const active = effectiveLever({
      sortMode: "efficiency",
      timerStyle: "loud",
      savingsFraming: true,
      decoy: { enabled: true, targetDealId: "combo" },
    });
    expect(active).not.toEqual(effectiveLever({ ...BTC_NEUTRAL_LEVER }));
    expect(active.savingsFraming).toBe(true);
    expect(active.decoy).toEqual({ targetDealId: "combo" });
  });
});

describe("opportunity-cost invariant", () => {
  it("rejects (against template) a session long enough to claim the whole pool", () => {
    const total = BEAT_THE_CLOCK_DEALS_V1.reduce((s, d) => s + d.timeCostS, 0);
    const s = validSpec();
    s.sessionDurationS = total; // exactly equal — still claimable, must reject
    const r = safeParseBeatTheClockSpec(s, BEAT_THE_CLOCK_TEMPLATE_V1);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.some((i) => i.includes("opportunity cost"))).toBe(true);
  });

  it("the curated pool's total time exceeds the default session", () => {
    const total = BEAT_THE_CLOCK_DEALS_V1.reduce((s, d) => s + d.timeCostS, 0);
    expect(total).toBeGreaterThan(BTC_DEFAULT_SESSION_DURATION_S);
  });
});
