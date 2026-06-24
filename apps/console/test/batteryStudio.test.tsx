import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  COUNTER_INTUITION_BATTERY_ITEMS_V1,
  COUNTER_INTUITION_BATTERY_TEMPLATE_V1,
} from "@senu/core/studio";
import { StudioBuilder } from "../components/StudioBuilder.js";
import {
  DEFAULT_STUDIO_FORM,
  BATTERY_TEMPLATE_ID,
  isBatteryForm,
  runBatteryPreFlight,
  recommendedSampleSize,
  buildBatterySpecFromForm,
  type StudioForm,
} from "../lib/studioSpec.js";

afterEach(cleanup);

/**
 * Counter-Intuition Battery in the Studio (epic #107, builds C/3 + D3/3). The battery
 * must be SELECTABLE in the paradigm picker, switch the form into battery mode (the
 * curated items render GROUPED into Scored / Forward buckets — scored items carry a
 * mechanism chip + `trueDirection` chip, forward items a mechanism chip + NO
 * trueDirection chip), the panel-size auto-fill
 * must derive the right required N from the SAME Bonferroni helper the gate enforces
 * (the 1116 case), and "use recommended" must prefill both N fields. An underpowered
 * battery BLOCKS Launch (client) — the server 422 is covered in handler.test.ts.
 *
 * The single-outcome Studio path stays byte-identical (its own studioGate.test +
 * handler.test cover it); these tests only add the battery surface.
 */

const BATTERY_FORM: StudioForm = {
  ...DEFAULT_STUDIO_FORM,
  templateId: BATTERY_TEMPLATE_ID,
};

describe("studioSpec bridge — battery dispatch & required-N", () => {
  it("isBatteryForm flips on the battery template id", () => {
    expect(isBatteryForm(DEFAULT_STUDIO_FORM)).toBe(false);
    expect(isBatteryForm(BATTERY_FORM)).toBe(true);
  });

  it("recommendedSampleSize is the Bonferroni 1116 case for the curated battery", () => {
    // 4 SCORED items (of 6 total), mde 0.1, alpha 0.05, blockSize 2, 50/50 →
    // Bonferroni α/4 → N≥1116. The correction family is the scored items ONLY;
    // the 2 forward preference items test no hypothesis and are exempt.
    const rec = recommendedSampleSize(BATTERY_FORM);
    expect(rec.requiredN).toBe(1116);
    expect(rec.bonferroniK).toBe(
      COUNTER_INTUITION_BATTERY_ITEMS_V1.filter((i) => i.kind === "ab").length,
    ); // 4 scored
  });

  it("the default 800 N underpowers the battery → the power row blocks", () => {
    // The static default (800) is BELOW the Bonferroni requirement (1116), so the
    // battery gate's power row blocks until the operator uses the recommended N.
    const result = runBatteryPreFlight(BATTERY_FORM);
    expect(result.blocked).toBe(true);
    const power = result.checks.find((c) => c.id === "power");
    expect(power?.status).toBe("block");
    expect(power?.detail).toContain("1116");
  });

  it("prefilling both N fields to the recommended value clears the power block", () => {
    const powered: StudioForm = {
      ...BATTERY_FORM,
      plannedN: 1116,
      reachableN: 1116,
    };
    const result = runBatteryPreFlight(powered);
    const power = result.checks.find((c) => c.id === "power");
    expect(power?.status).toBe("pass");
    expect(result.blocked).toBe(false);
  });

  it("recommendedSampleSize NEVER throws on an out-of-range alpha (codex P2 guard)", () => {
    // The alpha input isn't structurally constrained — an operator can type 2.
    // `zTwoSided` throws for alpha≥1; the display helper must NOT crash the render,
    // it returns a null placeholder and lets the gate report the schema block.
    for (const templateId of [DEFAULT_STUDIO_FORM.templateId, BATTERY_TEMPLATE_ID]) {
      const bad: StudioForm = { ...DEFAULT_STUDIO_FORM, templateId, alpha: 2 };
      expect(() => recommendedSampleSize(bad)).not.toThrow();
      expect(recommendedSampleSize(bad).requiredN).toBeNull();
      // A non-positive MDE is equally out of domain.
      const badMde: StudioForm = { ...DEFAULT_STUDIO_FORM, templateId, mde: 0 };
      expect(() => recommendedSampleSize(badMde)).not.toThrow();
      expect(recommendedSampleSize(badMde).requiredN).toBeNull();
    }
  });

  it("buildBatterySpecFromForm authors the curated items verbatim + comprehension", () => {
    const spec = buildBatterySpecFromForm(BATTERY_FORM);
    expect(spec.templateId).toBe(BATTERY_TEMPLATE_ID);
    expect(spec.items.map((i) => i.id)).toEqual(
      COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) => i.id),
    );
    expect(spec.comprehensionRequired).toBe(true);
    expect(spec.behaviorSchema).toBe(
      COUNTER_INTUITION_BATTERY_TEMPLATE_V1.behaviorSchemaId,
    );
  });
});

describe("StudioBuilder — battery paradigm", () => {
  it("offers the battery as a SELECTABLE (active) paradigm", () => {
    render(<StudioBuilder />);
    const btn = screen.getByTestId(
      `paradigm-${BATTERY_TEMPLATE_ID}`,
    ) as HTMLButtonElement;
    expect(btn).toBeTruthy();
    expect(btn.disabled).toBe(false);
  });

  it("selecting the battery switches into battery mode (item preview, no anchor field)", () => {
    render(<StudioBuilder />);
    // Single-outcome default: the anchor field is present, no battery preview.
    expect(screen.queryByTestId("field-anchorLabel")).toBeTruthy();
    expect(screen.queryByTestId("battery-items-preview")).toBeNull();

    fireEvent.click(screen.getByTestId(`paradigm-${BATTERY_TEMPLATE_ID}`));

    // Battery mode: the items preview appears; the GTP-only anchor + copy fields go.
    expect(screen.getByTestId("battery-items-preview")).toBeTruthy();
    expect(screen.getByTestId("battery-mode-banner")).toBeTruthy();
    expect(screen.queryByTestId("field-anchorLabel")).toBeNull();
    expect(screen.queryByTestId("field-copy")).toBeNull();
  });

  it("groups the curated items into labelled Scored / Forward buckets with counts", () => {
    render(<StudioBuilder />);
    fireEvent.click(screen.getByTestId(`paradigm-${BATTERY_TEMPLATE_ID}`));

    const scoredItems = COUNTER_INTUITION_BATTERY_ITEMS_V1.filter(
      (i) => i.kind === "ab",
    );
    const forwardItems = COUNTER_INTUITION_BATTERY_ITEMS_V1.filter(
      (i) => i.kind === "preference",
    );

    // Two labelled buckets, each with a header showing its count.
    const scoredBucket = screen.getByTestId("battery-bucket-scored");
    const forwardBucket = screen.getByTestId("battery-bucket-forward");
    expect(scoredBucket.textContent).toContain("Scored");
    expect(forwardBucket.textContent).toContain("Forward");
    expect(
      screen.getByTestId("battery-bucket-scored-count").textContent,
    ).toBe(String(scoredItems.length)); // 4
    expect(
      screen.getByTestId("battery-bucket-forward-count").textContent,
    ).toBe(String(forwardItems.length)); // 2

    // Each Scored item lives in the Scored bucket; each Forward item in Forward.
    for (const item of scoredItems) {
      expect(
        scoredBucket.querySelector(`[data-testid="battery-item-${item.id}"]`),
      ).toBeTruthy();
    }
    for (const item of forwardItems) {
      expect(
        forwardBucket.querySelector(`[data-testid="battery-item-${item.id}"]`),
      ).toBeTruthy();
    }

    // Every curated item still renders exactly once across the two buckets.
    const allRows = screen
      .getByTestId("battery-items-preview")
      .querySelectorAll('[data-testid^="battery-item-"]');
    expect(allRows.length).toBe(COUNTER_INTUITION_BATTERY_ITEMS_V1.length); // 6
  });

  it("each item renders its copy + a mechanism chip; trueDirection chips are SCORED-only", () => {
    render(<StudioBuilder />);
    fireEvent.click(screen.getByTestId(`paradigm-${BATTERY_TEMPLATE_ID}`));

    for (const item of COUNTER_INTUITION_BATTERY_ITEMS_V1) {
      // Each item row + its (English) copy renders. AB items show control +
      // treatment copy; preference items show their single prompt copy.
      const row = screen.getByTestId(`battery-item-${item.id}`);
      const firstLine = (t: { en: string }) => t.en.split("\n")[0];
      if (item.kind === "ab") {
        expect(row.textContent).toContain(firstLine(item.controlCopy));
        expect(row.textContent).toContain(firstLine(item.treatmentCopy));
      } else {
        expect(row.textContent).toContain(firstLine(item.copy));
      }

      // Every item carries a mechanism chip with its mechanism class.
      const mechChip = screen.getByTestId(`mechanism-chip-${item.id}`);
      expect(mechChip.textContent).toBe(item.mechanism);

      if (item.kind === "ab") {
        // SCORED items: a trueDirection chip with the right label + data attribute.
        const chip = screen.getByTestId(`direction-chip-${item.id}`);
        const expectedLabel =
          item.trueDirection === "treatment_higher"
            ? "treatment ↑"
            : "control ↑";
        expect(chip.textContent).toBe(expectedLabel);
        expect(chip.getAttribute("data-direction")).toBe(item.trueDirection);
      } else {
        // FORWARD preference items: NO trueDirection chip (the bucket header
        // conveys "no ground truth"). This is the D3 behavior change.
        expect(screen.queryByTestId(`direction-chip-${item.id}`)).toBeNull();
      }
    }
  });

  it("§9: the battery preview uses NO payout-green / lime fills", () => {
    render(<StudioBuilder />);
    fireEvent.click(screen.getByTestId(`paradigm-${BATTERY_TEMPLATE_ID}`));
    const html = screen.getByTestId("battery-items-preview").innerHTML;
    expect(html).not.toContain("var(--senu-payout)");
    expect(html).not.toContain("#1B7A4B"); // payout-green literal
    expect(html).not.toContain("#C8FF3D"); // lime literal — never a fill
  });

  it("DISPLAYS the derived required N (Bonferroni) next to the power inputs", () => {
    render(<StudioBuilder />);
    fireEvent.click(screen.getByTestId(`paradigm-${BATTERY_TEMPLATE_ID}`));
    const value = screen.getByTestId("recommended-n-value");
    expect(value.textContent).toBe("1116");
    // The label notes the Bonferroni correction across the 4 scored items.
    expect(screen.getByTestId("recommended-n").textContent).toContain(
      "Bonferroni α/4",
    );
  });

  it("an underpowered battery (default 800) DISABLES Launch", () => {
    render(<StudioBuilder />);
    fireEvent.click(screen.getByTestId(`paradigm-${BATTERY_TEMPLATE_ID}`));
    // The default planned/reachable 800 < 1116 → power blocks → Launch disabled.
    const launch = screen.getByTestId("launch-button") as HTMLButtonElement;
    expect(launch.disabled).toBe(true);
    const power = screen.getByTestId("check-power");
    expect(power.getAttribute("data-status")).toBe("block");
  });

  it("'use recommended' prefills both N fields → power passes → Launch enabled", () => {
    render(<StudioBuilder />);
    fireEvent.click(screen.getByTestId(`paradigm-${BATTERY_TEMPLATE_ID}`));

    fireEvent.click(screen.getByTestId("use-recommended-n"));

    // Both fields are now the derived required N (and stay editable).
    const planned = screen.getByTestId("field-plannedN") as HTMLInputElement;
    const reachable = screen.getByTestId("field-reachableN") as HTMLInputElement;
    expect(planned.value).toBe("1116");
    expect(reachable.value).toBe("1116");

    // The power row now passes; Launch is enabled.
    const power = screen.getByTestId("check-power");
    expect(power.getAttribute("data-status")).toBe("pass");
    expect(
      (screen.getByTestId("launch-button") as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("an out-of-range alpha does NOT crash the builder (shows '—', button disabled)", () => {
    render(<StudioBuilder />);
    fireEvent.click(screen.getByTestId(`paradigm-${BATTERY_TEMPLATE_ID}`));
    // Type an out-of-range alpha (2) — `zTwoSided` would throw; the render must not.
    fireEvent.change(screen.getByTestId("field-alpha"), {
      target: { value: "2" },
    });
    expect(screen.getByTestId("recommended-n-value").textContent).toBe("—");
    expect(
      (screen.getByTestId("use-recommended-n") as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("the auto-fill applies to the single-outcome paradigm too", () => {
    render(<StudioBuilder />);
    // GTP default: 800 already passes, but the recommended figure is shown + usable.
    const value = screen.getByTestId("recommended-n-value");
    expect(Number(value.textContent)).toBeGreaterThan(0);
    // Single-outcome: no Bonferroni note.
    expect(screen.getByTestId("recommended-n").textContent).not.toContain(
      "Bonferroni",
    );
    fireEvent.click(screen.getByTestId("use-recommended-n"));
    const planned = screen.getByTestId("field-plannedN") as HTMLInputElement;
    expect(planned.value).toBe(value.textContent);
  });
});
