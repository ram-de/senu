import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudioPreFlightGate } from "../components/StudioPreFlightGate.js";
import {
  DEFAULT_STUDIO_FORM,
  runStudioPreFlight,
  type StudioForm,
} from "../lib/studioSpec.js";

afterEach(cleanup);

/**
 * The Study Studio pre-flight gate (epic #87, build 4/5). The gate must render
 * EVERY `preFlightCheck` row the @senu/core validator returns, gate the Launch
 * button on `blocked`, and obey DESIGN §9 — a PASSING row is INK, never green.
 *
 * The checks are NOT re-implemented in the UI: these tests drive the gate with
 * the REAL `runStudioPreFlight` output so the rendered list IS the validator's.
 */

const noop = () => {};

function launchButton(): HTMLButtonElement {
  return screen.getByTestId("launch-button") as HTMLButtonElement;
}

describe("StudioPreFlightGate — renders the real preFlightCheck checklist", () => {
  it("renders one row per check the validator returns", () => {
    const result = runStudioPreFlight(DEFAULT_STUDIO_FORM);
    render(
      <StudioPreFlightGate result={result} onLaunch={noop} launching={false} />,
    );
    const rows = screen.getByTestId("preflight-list").querySelectorAll("li");
    expect(rows.length).toBe(result.checks.length);
    // Every check id surfaces as its own row (the UI mirrors the validator 1:1).
    for (const c of result.checks) {
      expect(screen.getByTestId(`check-${c.id}`)).toBeTruthy();
    }
  });

  it("a fully-valid spec passes every row (INK, §9) and ENABLES Launch", () => {
    const result = runStudioPreFlight(DEFAULT_STUDIO_FORM);
    expect(result.blocked).toBe(false);
    render(
      <StudioPreFlightGate result={result} onLaunch={noop} launching={false} />,
    );
    // Launch enabled when not blocked.
    expect(launchButton().disabled).toBe(false);
    // §9: every passing row is INK, never payout-green. Assert the mark + label
    // carry the ink color and NOT the payout-green token.
    for (const c of result.checks) {
      expect(c.status).toBe("pass");
      const row = screen.getByTestId(`check-${c.id}`);
      expect(row.getAttribute("data-status")).toBe("pass");
      const html = row.innerHTML;
      expect(html).toContain("var(--senu-ink)");
      expect(html).not.toContain("var(--senu-payout)");
      expect(html).not.toContain("#1B7A4B"); // payout-green literal
      expect(html).not.toContain("#C8FF3D"); // lime literal — never a fill
    }
  });

  it("an underpowered spec BLOCKS the power row and DISABLES Launch", () => {
    // reachableN « requiredN: a tiny panel cannot detect the MDE.
    const underpowered: StudioForm = {
      ...DEFAULT_STUDIO_FORM,
      reachableN: 10,
      plannedN: 10,
    };
    const result = runStudioPreFlight(underpowered);
    expect(result.blocked).toBe(true);
    render(
      <StudioPreFlightGate result={result} onLaunch={noop} launching={false} />,
    );
    // Launch is disabled while blocked.
    expect(launchButton().disabled).toBe(true);
    // The power row is the blocking one.
    const power = screen.getByTestId("check-power");
    expect(power.getAttribute("data-status")).toBe("block");
    // A blocking row uses error red, not ink-pass / green.
    expect(power.innerHTML).toContain("var(--senu-error)");
  });

  it("a blocked gate does not fire onLaunch (button is disabled)", () => {
    const result = runStudioPreFlight({
      ...DEFAULT_STUDIO_FORM,
      reachableN: 10,
      plannedN: 10,
    });
    const onLaunch = vi.fn();
    render(
      <StudioPreFlightGate
        result={result}
        onLaunch={onLaunch}
        launching={false}
      />,
    );
    fireEvent.click(launchButton());
    expect(onLaunch).not.toHaveBeenCalled();
  });

  it("a passing gate fires onLaunch on click", () => {
    const result = runStudioPreFlight(DEFAULT_STUDIO_FORM);
    const onLaunch = vi.fn();
    render(
      <StudioPreFlightGate
        result={result}
        onLaunch={onLaunch}
        launching={false}
      />,
    );
    fireEvent.click(launchButton());
    expect(onLaunch).toHaveBeenCalledTimes(1);
  });
});
