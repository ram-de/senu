import { describe, expect, it } from "vitest";
import {
  preFlightCheckBeatTheClock,
  requiredBeatTheClockSampleSize,
} from "../src/beatTheClockValidator.js";
import {
  BTC_NEUTRAL_LEVER,
  BTC_DEFAULT_SESSION_DURATION_S,
  BTC_DEFAULT_MIN_PAISE,
  BTC_DEFAULT_MAX_PAISE,
  type BeatTheClockSpec,
} from "../src/beatTheClock.js";
import { BEAT_THE_CLOCK_TEMPLATE_V1 } from "../src/templates.js";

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
    power: { mde: 0.1, n: 5000, alpha: 0.05 },
    primaryOutcome: "converted",
  };
}

const opts = (over: Partial<Parameters<typeof preFlightCheckBeatTheClock>[1]> = {}) => ({
  template: BEAT_THE_CLOCK_TEMPLATE_V1,
  reachableN: 5000,
  hasComprehensionCheck: true,
  ...over,
});

const byId = (r: ReturnType<typeof preFlightCheckBeatTheClock>, id: string) =>
  r.checks.find((c) => c.id === id);

describe("requiredBeatTheClockSampleSize", () => {
  it("uses the conservative two-proportion 80%-power sizing", () => {
    // MDE 0.1, alpha 0.05, balanced: perArm = ceil((1.96+0.8416)^2 * 0.5 / 0.01) ≈ 393
    // total ≈ ceil(393/0.5) = 786 → rounded up to multiple of blockSize 2 = 786.
    const { requiredN } = requiredBeatTheClockSampleSize(validSpec());
    expect(requiredN).toBe(786);
  });

  it("a tighter MDE demands a larger N", () => {
    const tight = validSpec();
    tight.power.mde = 0.05;
    const wide = validSpec();
    expect(
      requiredBeatTheClockSampleSize(tight).requiredN,
    ).toBeGreaterThan(requiredBeatTheClockSampleSize(wide).requiredN);
  });
});

describe("preFlightCheckBeatTheClock — happy path", () => {
  it("passes every check for a valid, powered, gated spec", () => {
    const r = preFlightCheckBeatTheClock(validSpec(), opts());
    expect(r.blocked).toBe(false);
    expect(byId(r, "schema_valid")?.status).toBe("pass");
    expect(byId(r, "payout_firewall")?.status).toBe("pass");
    expect(byId(r, "power")?.status).toBe("pass");
    expect(byId(r, "manipulation_present")?.status).toBe("pass");
    expect(byId(r, "firewall_no_leakage")?.status).toBe("pass");
    expect(byId(r, "comprehension_gate")?.status).toBe("pass");
    expect(byId(r, "demand_cue_lint")?.status).toBe("pass");
  });

  it("emits a stable, ordered checklist", () => {
    const r = preFlightCheckBeatTheClock(validSpec(), opts());
    expect(r.checks.map((c) => c.id)).toEqual([
      "schema_valid",
      "payout_firewall",
      "power",
      "manipulation_present",
      "firewall_no_leakage",
      "comprehension_gate",
      "demand_cue_lint",
    ]);
  });
});

describe("preFlightCheckBeatTheClock — the BLOCKING power gate is not weakened", () => {
  it("blocks an underpowered study (reachable < required)", () => {
    const r = preFlightCheckBeatTheClock(validSpec(), opts({ reachableN: 100 }));
    expect(byId(r, "power")?.status).toBe("block");
    expect(r.blocked).toBe(true);
  });

  it("blocks when the PLANNED n is below required even if the panel is huge", () => {
    const s = validSpec();
    s.power.n = 50; // planned to stop far short of requiredN
    const r = preFlightCheckBeatTheClock(s, opts({ reachableN: 1_000_000 }));
    expect(byId(r, "power")?.status).toBe("block");
    expect(r.blocked).toBe(true);
  });

  it("blocks an infeasible MDE (>= 1)", () => {
    const s = validSpec();
    s.power.mde = 1.5;
    const r = preFlightCheckBeatTheClock(s, opts());
    expect(byId(r, "power")?.status).toBe("block");
    expect(byId(r, "power")?.detail).toContain("infeasible");
  });
});

describe("preFlightCheckBeatTheClock — other gates", () => {
  it("blocks when the manipulation lever is identical to the baseline", () => {
    const s = validSpec();
    s.arms[1]!.lever = { ...BTC_NEUTRAL_LEVER }; // same as baseline
    const r = preFlightCheckBeatTheClock(s, opts());
    expect(byId(r, "manipulation_present")?.status).toBe("block");
    expect(r.blocked).toBe(true);
  });

  it("blocks a no-op lever full of inactive optional fields (codex P1)", () => {
    const s = validSpec();
    // Structurally different from baseline, but renders identically (no real delta).
    s.arms[1]!.lever = {
      sortMode: "value",
      timerStyle: "calm",
      savingsFraming: false,
      decoy: { enabled: false, targetDealId: "combo" },
    };
    const r = preFlightCheckBeatTheClock(s, opts());
    expect(byId(r, "manipulation_present")?.status).toBe("block");
    expect(r.blocked).toBe(true);
  });

  it("blocks when persona and behavior schemas collide (firewall)", () => {
    const s = validSpec();
    s.behaviorSchema = s.personaSchema;
    // also fix the template-envelope schema check by skipping the template here
    const r = preFlightCheckBeatTheClock(s, opts());
    expect(byId(r, "firewall_no_leakage")?.status).toBe("block");
    expect(r.blocked).toBe(true);
  });

  it("blocks when no comprehension check is present", () => {
    const r = preFlightCheckBeatTheClock(
      validSpec(),
      opts({ hasComprehensionCheck: false }),
    );
    expect(byId(r, "comprehension_gate")?.status).toBe("block");
    expect(r.blocked).toBe(true);
  });

  it("blocks a demand cue in an author-supplied badge label", () => {
    const s = validSpec();
    s.arms[1]!.lever.urgencyBadge = {
      dealId: "data",
      label: { en: "Obviously the best deal" },
    };
    const r = preFlightCheckBeatTheClock(s, opts());
    expect(byId(r, "demand_cue_lint")?.status).toBe("block");
    expect(byId(r, "demand_cue_lint")?.detail).toContain("obviously");
  });

  it("never throws on a malformed spec — emits fix-the-schema blocks", () => {
    const r = preFlightCheckBeatTheClock(
      { templateId: "beat_the_clock.v1" } as unknown as BeatTheClockSpec,
      opts(),
    );
    expect(byId(r, "schema_valid")?.status).toBe("block");
    expect(byId(r, "power")?.status).toBe("block");
    expect(byId(r, "manipulation_present")?.status).toBe("block");
    expect(r.blocked).toBe(true);
  });
});
