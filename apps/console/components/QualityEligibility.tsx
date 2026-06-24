"use client";

import { QUALITY_DIMENSIONS, type QualityDimension } from "@senu/core/studio";
import type { StudioForm } from "../lib/studioSpec";

/**
 * Quality-as-ELIGIBILITY (epic #115) — the authoring panel for who is ELIGIBLE to
 * take this study. The author opts INTO a per-dimension minimum on the respondent
 * quality vector (the fitness-not-rank Beta-Binomial profile); the launch persists
 * it as the study's `study_targeting_specs.minimums`, and the §8 v0 task-list filter
 * (`listAvailableTasks` → `meetsTargetingMinimums`) gates eligibility on it:
 * `mean ≥ θ ∧ nEff ≥ 3` on every required dimension.
 *
 * KEY SEMANTICS (surfaced honestly in the copy):
 *  - quality determines ELIGIBILITY, never a post-hoc rank;
 *  - it is NEVER a payment authority (`verifyCompletion` stays the sole money gate);
 *  - an EMPTY gate is open to ALL (the operator must opt in to restrict);
 *  - fresh/low-evidence respondents (nEff < 3 on a required dim) are EXCLUDED — the
 *    deliberate §8 v0 tradeoff, stated so the author isn't surprised.
 *
 * DESIGN §9 ink-not-green: every state here is INK; payout-green is reserved for
 * confirmed participant money only. Reuses the existing form-card / field / section-
 * label / hint vocabulary; no new tokens.
 */

/** Human labels for the dimensions (the enum values are snake_case). */
const DIMENSION_LABELS: Record<QualityDimension, string> = {
  identity_confidence: "Identity confidence",
  protocol_adherence: "Protocol adherence",
  attentive_deliberateness: "Attentive deliberateness",
  language_comfort_ta: "Language comfort (Tamil)",
  language_comfort_en: "Language comfort (English)",
  expressive_richness: "Expressive richness",
  local_context_salience: "Local-context salience",
  reliability: "Reliability",
  device_session_stability: "Device/session stability",
  experimental_neutrality: "Experimental neutrality",
};

export function QualityEligibility({
  form,
  set,
}: {
  form: StudioForm;
  set: <K extends keyof StudioForm>(key: K, value: StudioForm[K]) => void;
}) {
  const minimums = form.eligibilityMinimums;
  const activeCount = Object.keys(minimums).length;

  /** Toggle a dimension's gate on/off. On ⇒ seed a sensible default θ (0.6, the §8
   * doc's example); off ⇒ remove the key entirely (no gate on that axis). */
  function toggle(dim: QualityDimension, on: boolean) {
    const next = { ...minimums };
    if (on) next[dim] = next[dim] ?? 0.6;
    else delete next[dim];
    set("eligibilityMinimums", next);
  }

  /** Set a dimension's threshold θ (kept in [0,1] by the input; the server cleans
   * it again on launch). Only meaningful when the dimension is active. */
  function setThreshold(dim: QualityDimension, raw: string) {
    const n = Number(raw);
    if (Number.isNaN(n)) return;
    set("eligibilityMinimums", { ...minimums, [dim]: n });
  }

  return (
    <div className="form-card" data-testid="quality-eligibility" style={{ maxWidth: "none" }}>
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          marginBottom: 8,
        }}
      >
        <div className="section-label" style={{ margin: 0 }}>
          Quality eligibility
        </div>
        <div
          className="mono tnum"
          style={{ fontSize: 11, color: "var(--senu-ink-faint)" }}
          data-testid="quality-eligibility-count"
        >
          {activeCount === 0 ? "open to all" : `${activeCount} gate${activeCount > 1 ? "s" : ""}`}
        </div>
      </div>

      <div
        className="mono"
        style={{
          fontSize: 10.5,
          lineHeight: 1.55,
          color: "var(--senu-ink-faint)",
          marginBottom: 10,
        }}
      >
        Determines WHO is eligible to take this study — not a rank, never a payment
        gate. A required dimension needs <span style={{ color: "var(--senu-ink)" }}>mean ≥ θ</span>{" "}
        and at least 3 observations; thinner-evidence respondents are excluded. Leave
        all off to open the study to everyone.
      </div>

      <ul style={{ listStyle: "none", margin: 0, padding: 0 }} data-testid="quality-eligibility-list">
        {QUALITY_DIMENSIONS.map((dim) => {
          const active = dim in minimums;
          const theta = minimums[dim];
          return (
            <li
              key={dim}
              data-testid={`eligibility-${dim}`}
              data-active={active ? "true" : "false"}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "7px 0",
                borderBottom: "1px solid var(--senu-hairline)",
              }}
            >
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  flex: 1,
                  margin: 0,
                  textTransform: "none",
                  letterSpacing: 0,
                  fontSize: 12,
                }}
              >
                <input
                  type="checkbox"
                  data-testid={`eligibility-toggle-${dim}`}
                  checked={active}
                  onChange={(e) => toggle(dim, e.target.checked)}
                  style={{ width: "auto", height: "auto" }}
                />
                <span style={{ color: active ? "var(--senu-ink)" : "var(--senu-ink-muted)" }}>
                  {DIMENSION_LABELS[dim]}
                </span>
              </label>
              <input
                type="number"
                data-testid={`eligibility-threshold-${dim}`}
                aria-label={`${DIMENSION_LABELS[dim]} minimum`}
                step="0.05"
                min="0"
                max="1"
                disabled={!active}
                value={active ? theta : ""}
                placeholder="θ"
                onChange={(e) => setThreshold(dim, e.target.value)}
                style={{ width: 72, opacity: active ? 1 : 0.5 }}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
