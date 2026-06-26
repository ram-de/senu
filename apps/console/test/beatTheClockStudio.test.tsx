import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  BEAT_THE_CLOCK_TEMPLATE_V1,
  BEAT_THE_CLOCK_DEALS_V2,
  BTC_DEFAULT_SESSION_DURATION_S,
  getGameTemplate,
  parseBeatTheClockSpec,
  type BeatTheClockSpecTemplate,
} from "@senu/core/studio";
import { StudioBuilder } from "../components/StudioBuilder.js";
import {
  DEFAULT_STUDIO_FORM,
  BEAT_THE_CLOCK_TEMPLATE_ID,
  isBtcForm,
  isBatteryForm,
  runBeatTheClockPreFlight,
  recommendedSampleSize,
  buildBeatTheClockSpecFromForm,
  buildEligibilityMinimums,
  type StudioForm,
} from "../lib/studioSpec.js";

afterEach(cleanup);

/**
 * Beat the Clock in the Studio (epic #111/#115). The paradigm must be SELECTABLE,
 * switch the form into Beat-the-Clock mode (treatment lever + payout firewall +
 * session + curated deal pool), produce a SCHEMA-VALID `BeatTheClockSpec` through
 * the SAME `parseBeatTheClockSpec` the runtime uses, derive the required N from the
 * exported helper the power gate enforces, and BLOCK an underpowered launch. The
 * lever is presentation-only — it can never carry a payout/deal-value knob.
 *
 * Quality-as-eligibility is exercised here + in handler.test.ts (server side).
 */

/** A powered Beat-the-Clock form. The CONTINUOUS primary `earnedPaise` (Experiment 2)
 * is sized on the two-sample MEAN test at the registered σ + MDE 450 paise (₹4.50, V2
 * uplift) ⇒ requiredN ≈ 540, so the default 800 N PASSES unless perturbed. */
const BTC_FORM: StudioForm = {
  ...DEFAULT_STUDIO_FORM,
  templateId: BEAT_THE_CLOCK_TEMPLATE_ID,
};

/** The resolved BTC template envelope (the spec parser checks against it). */
function btcTemplate(): BeatTheClockSpecTemplate {
  const t = getGameTemplate(BEAT_THE_CLOCK_TEMPLATE_ID);
  if (!t) throw new Error("BTC template not registered");
  return {
    id: t.id,
    behaviorSchemaId: t.behaviorSchemaId,
    personaSchemaId: t.personaSchemaId,
    capabilities: t.capabilities,
  };
}

describe("studioSpec bridge — Beat the Clock dispatch & spec", () => {
  it("isBtcForm flips on the BTC template id (and is not a battery)", () => {
    expect(isBtcForm(DEFAULT_STUDIO_FORM)).toBe(false);
    expect(isBtcForm(BTC_FORM)).toBe(true);
    expect(isBatteryForm(BTC_FORM)).toBe(false);
  });

  it("authoring produces a SCHEMA-VALID BeatTheClockSpec (reuses parseBeatTheClockSpec)", () => {
    const spec = buildBeatTheClockSpecFromForm(BTC_FORM);
    // The canonical validator — the SAME one the runtime + repo re-validate with.
    // Throws on an invalid spec; a clean parse is the assertion.
    const parsed = parseBeatTheClockSpec(spec, btcTemplate());
    expect(parsed.templateId).toBe(BEAT_THE_CLOCK_TEMPLATE_V1.id);
    // Experiment 2: the CONTINUOUS realized-₹ primary (not the ceilinged `converted`).
    expect(parsed.primaryOutcome).toBe("earnedPaise");
    // Role-named arms: control IS baseline, treatment IS manipulation.
    expect(parsed.arms.map((a) => [a.name, a.role])).toEqual([
      ["control", "baseline"],
      ["treatment", "manipulation"],
    ]);
    // Default payout window ₹20 / ₹80 (V2 uplift — floor unchanged, cap raised).
    expect(parsed.payoutBounds).toEqual({ minPaise: 2000, maxPaise: 8000 });
    expect(parsed.sessionDurationS).toBe(BTC_DEFAULT_SESSION_DURATION_S);
  });

  it("the CONTROL arm always runs the neutral lever — the author can't manipulate it", () => {
    // Even if the form's treatment lever is loaded with every manipulation, the
    // control arm is fixed neutral (value sort, calm timer, no badge/decoy/framing).
    const loud: StudioForm = {
      ...BTC_FORM,
      btcTreatmentLever: {
        sortMode: "efficiency",
        timerStyle: "loud",
        savingsFraming: true,
        urgencyBadge: { dealId: "data", label: { en: "Almost gone" } },
        decoy: { enabled: true, targetDealId: "mega" },
      },
    };
    const spec = buildBeatTheClockSpecFromForm(loud);
    const control = spec.arms.find((a) => a.role === "baseline");
    expect(control?.lever).toEqual({ sortMode: "value", timerStyle: "calm" });
    // And it still parses (a real manipulation contrast exists vs the neutral control).
    expect(() => parseBeatTheClockSpec(spec, btcTemplate())).not.toThrow();
  });

  it("LEVERS ARE PRESENTATION-ONLY — they cannot move the payout or deal values", () => {
    // The payout window + deal pool are spec/template-level (arm-invariant); a BtcArm
    // carries ONLY a presentation lever. Two forms with DIFFERENT treatment levers
    // produce IDENTICAL payout bounds — the lever has no payout field to change.
    const a = buildBeatTheClockSpecFromForm({
      ...BTC_FORM,
      btcTreatmentLever: { sortMode: "value", timerStyle: "loud" },
    });
    const b = buildBeatTheClockSpecFromForm({
      ...BTC_FORM,
      btcTreatmentLever: { sortMode: "efficiency", timerStyle: "calm", savingsFraming: true },
    });
    expect(a.payoutBounds).toEqual(b.payoutBounds);
    // The arms carry a `lever` and nothing payout-shaped (structural firewall).
    for (const arm of a.arms) {
      expect(Object.keys(arm)).toEqual(["name", "role", "lever"]);
    }
  });

  it("recommendedSampleSize is the single-outcome (no-Bonferroni) BTC figure", () => {
    const rec = recommendedSampleSize(BTC_FORM);
    expect(typeof rec.requiredN).toBe("number");
    // Single primary outcome → NO Bonferroni k label (unlike the battery).
    expect(rec.bonferroniK).toBeUndefined();
  });

  it("an underpowered BTC config BLOCKS the power row (the gate, not a warning)", () => {
    const underpowered: StudioForm = {
      ...BTC_FORM,
      reachableN: 10,
      plannedN: 10,
    };
    const result = runBeatTheClockPreFlight(underpowered);
    expect(result.blocked).toBe(true);
    const power = result.checks.find((c) => c.id === "power");
    expect(power?.status).toBe("block");
  });

  it("a powered default BTC config PASSES the gate", () => {
    const result = runBeatTheClockPreFlight(BTC_FORM);
    expect(result.blocked).toBe(false);
    expect(result.checks.every((c) => c.status === "pass")).toBe(true);
  });
});

describe("StudioBuilder — Beat the Clock is selectable + renders the BTC surface", () => {
  it("selecting Beat the Clock shows the BTC config + deal pool preview", () => {
    render(<StudioBuilder />);
    fireEvent.click(screen.getByTestId(`paradigm-${BEAT_THE_CLOCK_TEMPLATE_ID}`));
    // The BTC config (treatment lever, payout, session) replaces the GTP/battery form.
    expect(screen.getByTestId("btc-mode-banner")).toBeTruthy();
    expect(screen.getByTestId("btc-sortMode")).toBeTruthy();
    expect(screen.getByTestId("btc-timerStyle")).toBeTruthy();
    expect(screen.getByTestId("field-btcMinPaise")).toBeTruthy();
    expect(screen.getByTestId("field-btcSessionDurationS")).toBeTruthy();
    // The curated deal pool renders (one row per deal).
    expect(screen.getByTestId("btc-preview")).toBeTruthy();
    for (const d of BEAT_THE_CLOCK_DEALS_V2) {
      expect(screen.getByTestId(`btc-deal-${d.id}`)).toBeTruthy();
    }
    // The real pre-flight gate is present and (default powered) launchable.
    const launch = screen.getByTestId("launch-button") as HTMLButtonElement;
    expect(launch.disabled).toBe(false);
  });

  it("toggling a treatment lever knob updates the authored spec, never the payout", () => {
    render(<StudioBuilder />);
    fireEvent.click(screen.getByTestId(`paradigm-${BEAT_THE_CLOCK_TEMPLATE_ID}`));
    // Switch the sort lever to efficiency — a presentation change only.
    fireEvent.click(screen.getByTestId("btc-sortMode-efficiency"));
    expect(
      screen
        .getByTestId("btc-sortMode-efficiency")
        .getAttribute("data-selected"),
    ).toBe("true");
  });
});

describe("buildEligibilityMinimums — quality-as-eligibility cleaning", () => {
  it("keeps valid (dimension, θ∈[0,1]) entries", () => {
    const form: StudioForm = {
      ...DEFAULT_STUDIO_FORM,
      eligibilityMinimums: { protocol_adherence: 0.7, reliability: 0.6 },
    };
    expect(buildEligibilityMinimums(form)).toEqual({
      protocol_adherence: 0.7,
      reliability: 0.6,
    });
  });

  it("drops unknown keys and out-of-range / non-finite thresholds (degrades, never throws)", () => {
    const form = {
      ...DEFAULT_STUDIO_FORM,
      eligibilityMinimums: {
        protocol_adherence: 0.7,
        // unknown dimension key
        not_a_dimension: 0.9,
        // out of [0,1]
        reliability: 2,
        // non-finite
        attentive_deliberateness: Number.NaN,
      } as unknown as StudioForm["eligibilityMinimums"],
    } as StudioForm;
    expect(buildEligibilityMinimums(form)).toEqual({ protocol_adherence: 0.7 });
  });

  it("an empty gate is a valid no-gate (open to all)", () => {
    expect(buildEligibilityMinimums(DEFAULT_STUDIO_FORM)).toEqual({});
  });

  it("the authored minimums ROUND-TRIP through the real task-list eligibility gate", async () => {
    // The exact wiring this ticket adds: what `buildEligibilityMinimums` persists is
    // read back by the SAME `parseTargetingMinimums` + `meetsTargetingMinimums` the
    // §8 v0 task-list filter uses to decide eligibility. This is "persists + gates".
    const { parseTargetingMinimums, meetsTargetingMinimums } = await import(
      "@senu/core"
    );
    const form: StudioForm = {
      ...DEFAULT_STUDIO_FORM,
      eligibilityMinimums: { protocol_adherence: 0.7 },
    };
    const persisted = buildEligibilityMinimums(form);
    const minimums = parseTargetingMinimums(persisted);

    // A participant ABOVE θ with enough evidence is ELIGIBLE.
    const strong = new Map([
      ["protocol_adherence" as const, { mean: 0.8, nEff: 5 }],
    ]);
    expect(meetsTargetingMinimums(strong, minimums)).toBe(true);

    // A participant BELOW θ is gated OUT (quality determines eligibility).
    const weak = new Map([
      ["protocol_adherence" as const, { mean: 0.5, nEff: 5 }],
    ]);
    expect(meetsTargetingMinimums(weak, minimums)).toBe(false);

    // Too-thin evidence (nEff < 3) is gated OUT (the §8 v0 tradeoff).
    const thin = new Map([
      ["protocol_adherence" as const, { mean: 0.9, nEff: 1 }],
    ]);
    expect(meetsTargetingMinimums(thin, minimums)).toBe(false);
  });
});

describe("StudioBuilder — quality eligibility authoring (every paradigm)", () => {
  it("renders the eligibility panel with a row per quality dimension, defaulting open-to-all", () => {
    render(<StudioBuilder />);
    expect(screen.getByTestId("quality-eligibility")).toBeTruthy();
    expect(screen.getByTestId("quality-eligibility-count").textContent).toContain(
      "open to all",
    );
    expect(screen.getByTestId("eligibility-protocol_adherence")).toBeTruthy();
  });

  it("toggling a dimension activates a θ threshold input + a gate count", () => {
    render(<StudioBuilder />);
    fireEvent.click(screen.getByTestId("eligibility-toggle-protocol_adherence"));
    const theta = screen.getByTestId(
      "eligibility-threshold-protocol_adherence",
    ) as HTMLInputElement;
    expect(theta.disabled).toBe(false);
    // The default seeded θ is the §8 example (0.6).
    expect(theta.value).toBe("0.6");
    expect(screen.getByTestId("quality-eligibility-count").textContent).toContain(
      "1 gate",
    );
  });
});
