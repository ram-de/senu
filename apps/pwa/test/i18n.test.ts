import { describe, expect, it } from "vitest";
import { DEFAULT_LANG, isLang, t, translator } from "../lib/i18n.js";

describe("i18n dictionary", () => {
  it("defaults to English", () => {
    expect(DEFAULT_LANG).toBe("en");
  });

  it("returns Tamil strings when ta is chosen, English otherwise", () => {
    expect(t("en", "splash_cta")).toBe("Get started");
    expect(t("ta", "splash_cta")).toBe("தொடங்கு");
  });

  it("carries the exact DPDP consent copy in English", () => {
    expect(t("en", "consent_copy")).toBe(
      "I am 18 or older and consent to Senu processing my data under the DPDP Act, 2023, for behavioral research, anonymized before any export.",
    );
  });

  it("keeps the canonical DPDP Act English legal text inside the Tamil consent string", () => {
    // The act is English-named; the Tamil string glosses then includes the exact
    // legal copy so meaning is never lost.
    expect(t("ta", "consent_copy")).toContain(
      "consent to Senu processing my data under the DPDP Act, 2023",
    );
  });

  it("validates language codes", () => {
    expect(isLang("en")).toBe(true);
    expect(isLang("ta")).toBe(true);
    expect(isLang("fr")).toBe(false);
  });

  it("translator binds a language", () => {
    const ta = translator("ta");
    expect(ta("nav_tasks")).toBe("பணிகள்");
  });
});
