"use client";

import { useEffect, useState } from "react";

/**
 * Daylight / Oxblood theme toggle (Seal foundation, PR1).
 *
 * A small, accessible segmented control that lives on the Profile screen. It
 * persists the choice to localStorage("senu-theme") and applies data-theme to
 * <html> live (no reload), mirroring the no-FOUC init script in layout.tsx
 * (explicit choice wins; light is the no-signal default).
 *
 * Bilingual labels follow the app's en-primary / ta-secondary pattern. This is
 * foundation only — kept tasteful and minimal, not the full screen redesign.
 *
 * §9: this control carries no payout-green and no rationed marigold — it is a
 * quiet settings affordance, styled with maroon brand tint only.
 */
type Theme = "light" | "dark";

const STORAGE_KEY = "senu-theme";

function readTheme(): Theme {
  if (typeof document !== "undefined") {
    const t = document.documentElement.dataset.theme;
    if (t === "dark" || t === "light") return t;
  }
  return "light";
}

function applyTheme(theme: Theme): void {
  try {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Storage blocked (private mode): still apply for this session.
    document.documentElement.dataset.theme = theme;
  }
}

const OPTIONS: ReadonlyArray<{ value: Theme; en: string; ta: string }> = [
  { value: "light", en: "Daylight", ta: "பகல்" },
  { value: "dark", en: "Oxblood", ta: "இரவு" },
];

export function ThemeToggle() {
  // SSR-safe: render the no-signal default, then sync to the real value after
  // mount. suppressHydrationWarning on <html> covers the data-theme difference;
  // this component itself hydrates to "light" then corrects, with no DOM swap
  // that would flash (it only re-marks aria-pressed / the active class).
  const [theme, setTheme] = useState<Theme>("light");

  useEffect(() => {
    setTheme(readTheme());
  }, []);

  function choose(next: Theme) {
    if (next === theme) return;
    setTheme(next);
    applyTheme(next);
  }

  return (
    <div className="profile-card" style={{ marginTop: 12 }}>
      <div className="profile-row" style={{ borderBottom: "none" }}>
        <span className="k">
          Theme
          <span className="theme-toggle-k-ta"> · தீம்</span>
        </span>
        <div
          className="theme-toggle"
          role="group"
          aria-label="Theme — தீம்"
          data-testid="theme-toggle"
        >
          {OPTIONS.map((opt) => {
            const on = theme === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                className={`theme-toggle-opt${on ? " on" : ""}`}
                aria-pressed={on}
                onClick={() => choose(opt.value)}
                data-testid={`theme-opt-${opt.value}`}
              >
                <span className="theme-toggle-en">{opt.en}</span>
                <span className="theme-toggle-ta">{opt.ta}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
