import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { OnboardingFlow } from "../components/OnboardingFlow.js";

afterEach(cleanup);

describe("OnboardingFlow (smoke)", () => {
  it("renders the trust splash: mark, English default, and a Tamil toggle", () => {
    render(<OnboardingFlow />);
    expect(screen.getByAltText("Senu")).toBeTruthy();
    // English is the default headline accent.
    expect(screen.getByText("human judgment.")).toBeTruthy();
    // Both language buttons present; English active.
    const en = screen.getByRole("button", { name: "English" });
    const ta = screen.getByRole("button", { name: "தமிழ்" });
    expect(en.getAttribute("aria-pressed")).toBe("true");
    expect(ta.getAttribute("aria-pressed")).toBe("false");
  });

  it("shows the three proof cards before the ask", () => {
    render(<OnboardingFlow />);
    expect(screen.getByText("Instant UPI payout")).toBeTruthy();
    expect(screen.getByText("No joining fee")).toBeTruthy();
    expect(screen.getByText("Every ₹ in passbook")).toBeTruthy();
  });

  it("frames the sample receipt as an EXAMPLE, never the viewer's money (§9)", () => {
    render(<OnboardingFlow />);
    // The receipt amount uses payout-green, so it MUST be labeled an example.
    expect(screen.getByText("+₹12")).toBeTruthy();
    expect(screen.getByText("e.g.")).toBeTruthy();
    expect(
      screen.getByText("Example — a past payout to another student"),
    ).toBeTruthy();
    // The masked sample VPA makes clear it is someone else's payout.
    expect(screen.getByText(/priya@oksbi/)).toBeTruthy();
  });

  it("shows the PIN safety warning and the Verify & earn CTA", () => {
    render(<OnboardingFlow />);
    expect(
      screen.getByText(/Senu will never ask for your UPI PIN/),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Verify & earn" }),
    ).toBeTruthy();
  });

  it("switches the splash copy to Tamil when தமிழ் is chosen", () => {
    render(<OnboardingFlow />);
    fireEvent.click(screen.getByRole("button", { name: "தமிழ்" }));
    expect(screen.queryByText("Instant UPI payout")).toBeNull();
    expect(screen.getByText("உடனடி UPI பணம்")).toBeTruthy();
  });

  it("advances splash → phone with the +91 prefix and a disabled CTA until valid", () => {
    render(<OnboardingFlow />);
    fireEvent.click(screen.getByRole("button", { name: "Verify & earn" }));

    // Phone screen now visible.
    expect(screen.getByText("Your phone number")).toBeTruthy();
    expect(screen.getByText("+91")).toBeTruthy();

    const cta = screen.getByRole("button", { name: "Send code" });
    expect((cta as HTMLButtonElement).disabled).toBe(true);

    const input = screen.getByLabelText("Mobile number") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "9876543210" } });
    expect((cta as HTMLButtonElement).disabled).toBe(false);
  });
});
