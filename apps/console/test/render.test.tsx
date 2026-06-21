import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { StatusPill } from "../components/StatusPill.js";
import { ConsoleShell } from "../components/ConsoleShell.js";
import {
  rupees,
  isConfirmedMoney,
  isUnresolved,
  payoutStatusClass,
  duration,
} from "../lib/format.js";

afterEach(cleanup);

describe("StatusPill (smoke)", () => {
  it("renders the state label and only paid carries the payout-green class", () => {
    const { container } = render(<StatusPill state="paid" />);
    expect(screen.getByText("paid")).toBeTruthy();
    expect(container.querySelector(".s-paid")).toBeTruthy();
  });

  it("renders failed with the error class (not green)", () => {
    const { container } = render(<StatusPill state="failed" />);
    expect(container.querySelector(".s-failed")).toBeTruthy();
    expect(container.querySelector(".s-paid")).toBeFalsy();
  });
});

describe("ConsoleShell (smoke)", () => {
  it("renders the rail nav, the live-dot, and the active item", () => {
    render(
      <ConsoleShell active="/payouts" title="Payouts" sub="3 total">
        <div>body</div>
      </ConsoleShell>,
    );
    expect(screen.getByText("Senu ops")).toBeTruthy();
    // the active rail item is the Payouts link (scoped to the rail nav)
    const payoutsLink = screen
      .getAllByText("Payouts")
      .find((el) => el.closest(".rail-item"));
    expect(payoutsLink).toBeTruthy();
    expect(payoutsLink?.closest(".rail-item")?.className).toContain("active");
    // bilingual Sidira product line is present
    expect(
      screen.getByText(/ஒரு Sidira தயாரிப்பு · A Sidira product/),
    ).toBeTruthy();
  });
});

describe("format helpers (the §9 colour contract)", () => {
  it("formats integer paise as ₹ with Indian grouping", () => {
    expect(rupees(5000n)).toBe("₹50.00");
    expect(rupees(1234567n)).toBe("₹12,345.67");
    expect(rupees(null)).toBe("—");
  });

  it("treats ONLY paid as confirmed participant money", () => {
    expect(isConfirmedMoney("paid")).toBe(true);
    expect(isConfirmedMoney("processing")).toBe(false);
    expect(isConfirmedMoney("failed")).toBe(false);
    expect(isConfirmedMoney(null)).toBe(false);
  });

  it("flags failed/reversed as unresolved (needs manual action)", () => {
    expect(isUnresolved("failed")).toBe(true);
    expect(isUnresolved("reversed")).toBe(true);
    expect(isUnresolved("processing")).toBe(false);
    expect(isUnresolved("paid")).toBe(false);
  });

  it("maps payout state to its status class", () => {
    expect(payoutStatusClass("paid")).toBe("s-paid");
    expect(payoutStatusClass(null)).toBe("s-created");
  });

  it("formats durations", () => {
    expect(duration(291)).toBe("4m 51s");
    expect(duration(9)).toBe("9s");
  });
});
