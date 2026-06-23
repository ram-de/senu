import {
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeToggle } from "../components/ThemeToggle.js";

// jsdom in this version ships a non-functional localStorage stub; install a real
// in-memory one so we can assert persistence the way the app actually uses it.
function makeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    key: (i) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
}

beforeEach(() => {
  vi.stubGlobal("localStorage", makeStorage());
  delete document.documentElement.dataset.theme;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.theme;
});

describe("ThemeToggle (Seal foundation, PR1)", () => {

  it("renders both options with bilingual labels (English primary, Tamil secondary)", () => {
    render(<ThemeToggle />);
    const light = screen.getByTestId("theme-opt-light");
    const dark = screen.getByTestId("theme-opt-dark");
    expect(light.textContent).toContain("Daylight");
    expect(light.textContent).toContain("பகல்");
    expect(dark.textContent).toContain("Oxblood");
    expect(dark.textContent).toContain("இரவு");
  });

  it("defaults to light when there is no stored choice and no data-theme", () => {
    render(<ThemeToggle />);
    expect(screen.getByTestId("theme-opt-light").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByTestId("theme-opt-dark").getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("reflects the current data-theme on mount", () => {
    document.documentElement.dataset.theme = "dark";
    render(<ThemeToggle />);
    expect(screen.getByTestId("theme-opt-dark").getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("applies data-theme live and persists to localStorage on choose", () => {
    render(<ThemeToggle />);
    fireEvent.click(screen.getByTestId("theme-opt-dark"));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem("senu-theme")).toBe("dark");

    fireEvent.click(screen.getByTestId("theme-opt-light"));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(localStorage.getItem("senu-theme")).toBe("light");
  });
});
