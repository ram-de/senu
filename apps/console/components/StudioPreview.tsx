"use client";

import type { StudySpec } from "@senu/core/studio";
import type { StudioForm } from "../lib/studioSpec";

/**
 * The pre-trial persona prompts + comprehension prompt shown in the preview.
 * These mirror `GUESS_THE_PRICE_PERSONA_ITEMS` / `GUESS_THE_PRICE_COMPREHENSION`
 * in @senu/core's `gameRuntime.ts` (the runner's source of truth), inlined here
 * as DISPLAY-ONLY copy: `gameRuntime.ts` imports `node:crypto` (for the
 * server-side arm assignment), so it cannot be pulled into this client bundle.
 * The actual participant runner still reads the core constants — these strings
 * are a faithful preview, not a second runtime source.
 */
const PERSONA_PROMPTS: readonly string[] = [
  "When you shop, how much does the price drive your choice?",
  "How familiar are you with everyday product prices?",
  "When you guess a price, you usually guess…",
];
const COMPREHENSION_PROMPT = "In this task, what are you deciding?";

/**
 * Study Studio LIVE PREVIEW (epic #87, build 4/5). A faithful, compact summary of
 * the authored spec + the phone game the participant will see — it does NOT embed
 * the real PWA runtime (that is the participant app); it renders the spec's shape
 * (the two arms, the pre-trial persona block, the comprehension gate, the power
 * line) so the operator can read what they've built before the gate runs.
 *
 * DESIGN: warm-paper surfaces, ink text, mono + tnum on every number. No green
 * fills (§9 — green is confirmed participant money only); no shadows; 4px radius.
 */
export function StudioPreview({
  form,
  spec,
}: {
  form: StudioForm;
  spec: StudySpec;
}) {
  const baseline = spec.randomization.allocation[0] ?? 0;
  const manip = spec.randomization.allocation[1] ?? 0;
  return (
    <div className="form-card" data-testid="studio-preview">
      <div className="section-label" style={{ marginTop: 0 }}>
        Live preview
      </div>

      {/* The two role-named arms (§11). */}
      <div className="section-label">Arms</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <ArmCard
          name="calm"
          role="baseline"
          share={baseline}
          line="No price anchor — buy decision only"
        />
        <ArmCard
          name="urgent"
          role="manipulation"
          share={manip}
          line={`Price anchor shown: ${form.anchorLabel || "(unset)"}`}
        />
      </div>

      {/* Pre-trial persona block (the firewall — collected before the arm). */}
      <div className="section-label">Persona block (pre-trial)</div>
      <ul
        className="mono"
        style={{
          margin: 0,
          paddingLeft: 16,
          fontSize: 11,
          lineHeight: 1.7,
          color: "var(--senu-ink-muted)",
        }}
      >
        {PERSONA_PROMPTS.map((prompt) => (
          <li key={prompt}>{prompt}</li>
        ))}
      </ul>

      {/* Comprehension gate (build #7). */}
      <div className="section-label">Comprehension gate</div>
      <div
        className="mono"
        style={{ fontSize: 11, color: "var(--senu-ink-muted)", lineHeight: 1.6 }}
      >
        {form.hasComprehensionCheck ? (
          <>“{COMPREHENSION_PROMPT}” — present</>
        ) : (
          <span style={{ color: "var(--senu-warn)" }}>
            No comprehension check authored
          </span>
        )}
      </div>

      {/* Power line. */}
      <div className="section-label">Power</div>
      <div
        className="mono tnum"
        style={{ fontSize: 11, color: "var(--senu-ink-muted)", lineHeight: 1.7 }}
      >
        MDE {spec.power.mde} · α {spec.power.alpha} · planned N {spec.power.n} ·
        reachable {form.reachableN} · block {spec.randomization.blockSize} ·
        outcome “{spec.primaryOutcome}”
      </div>
    </div>
  );
}

/** One arm summary card. The arm-role badge is an ink chip — never a green/lime
 * fill (§9). */
function ArmCard({
  name,
  role,
  share,
  line,
}: {
  name: string;
  role: string;
  share: number;
  line: string;
}) {
  return (
    <div
      style={{
        border: "1px solid var(--senu-hairline)",
        borderRadius: "var(--senu-r-admin)",
        background: "var(--senu-surface-sunk)",
        padding: "10px 12px",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <span
          className="mono"
          style={{ fontSize: 12, fontWeight: 600, color: "var(--senu-ink)" }}
        >
          {name}
        </span>
        <span className="chip clean" style={{ fontSize: 9.5 }}>
          {role}
        </span>
      </div>
      <div
        className="mono tnum"
        style={{ fontSize: 10.5, color: "var(--senu-ink-faint)", marginTop: 2 }}
      >
        {(share * 100).toFixed(0)}% of panel
      </div>
      <div
        className="mono"
        style={{
          fontSize: 10.5,
          color: "var(--senu-ink-muted)",
          marginTop: 6,
          lineHeight: 1.5,
        }}
      >
        {line}
      </div>
    </div>
  );
}
