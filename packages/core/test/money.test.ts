import { describe, expect, it } from "vitest";
import {
  MoneyError,
  addPaise,
  formatPaise,
  paise,
  rupeesToPaise,
  subPaise,
} from "../src/money.js";

describe("money", () => {
  it("constructs safe non-negative integer paise", () => {
    expect(paise(0)).toBe(0);
    expect(paise(5000)).toBe(5000);
  });

  it("rejects floats and negatives", () => {
    expect(() => paise(1.5)).toThrow(MoneyError);
    expect(() => paise(-1)).toThrow(MoneyError);
    expect(() => paise(Number.MAX_SAFE_INTEGER + 2)).toThrow(MoneyError);
  });

  it("converts rupees to paise without float drift", () => {
    expect(rupeesToPaise(30)).toBe(3000);
    expect(rupeesToPaise(30.5)).toBe(3050);
    expect(rupeesToPaise(1.1)).toBe(110); // 1.1 * 100 = 110.00000000000001 in float
  });

  it("adds and subtracts in paise", () => {
    expect(addPaise(paise(3000), paise(50))).toBe(3050);
    expect(subPaise(paise(3050), paise(50))).toBe(3000);
    expect(() => subPaise(paise(10), paise(20))).toThrow(MoneyError);
  });

  it("formats with Indian grouping and 2 paisa digits", () => {
    expect(formatPaise(3050)).toBe("₹30.50");
    expect(formatPaise(100)).toBe("₹1.00");
    expect(formatPaise(5)).toBe("₹0.05");
    expect(formatPaise(1234567890)).toBe("₹1,23,45,678.90");
    expect(formatPaise(-3050)).toBe("-₹30.50");
  });
});
