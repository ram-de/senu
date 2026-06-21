import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { OnboardingFlow } from "../components/OnboardingFlow.js";

afterEach(cleanup);

describe("OnboardingFlow (smoke)", () => {
  it("renders the splash with the wordmark, English default, and a Tamil toggle", () => {
    render(<OnboardingFlow />);
    expect(screen.getByAltText("Senu")).toBeTruthy();
    // English is the default tag.
    expect(screen.getByText("5 minutes. Real money.")).toBeTruthy();
    // Both language buttons present; English active.
    const en = screen.getByRole("button", { name: "English" });
    const ta = screen.getByRole("button", { name: "தமிழ்" });
    expect(en.getAttribute("aria-pressed")).toBe("true");
    expect(ta.getAttribute("aria-pressed")).toBe("false");
  });

  it("switches to Tamil copy when தமிழ் is chosen", () => {
    render(<OnboardingFlow />);
    fireEvent.click(screen.getByRole("button", { name: "தமிழ்" }));
    expect(screen.getByText("5 நிமிடம். உண்மையான பணம்.")).toBeTruthy();
  });

  it("advances splash → phone with the +91 prefix and a disabled CTA until valid", () => {
    render(<OnboardingFlow />);
    fireEvent.click(screen.getByRole("button", { name: "Get started" }));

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
