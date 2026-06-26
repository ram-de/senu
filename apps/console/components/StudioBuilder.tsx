"use client";

import { useMemo, useState } from "react";
import {
  GUESS_THE_PRICE_TEMPLATE_V1,
  COUNTER_INTUITION_BATTERY_TEMPLATE_V1,
  BEAT_THE_CLOCK_TEMPLATE_V1,
} from "@senu/core/studio";
import {
  DEFAULT_STUDIO_FORM,
  buildSpecFromForm,
  isBatteryForm,
  isBtcForm,
  runPreFlightForForm,
  recommendedSampleSize,
  type StudioForm,
} from "../lib/studioSpec";
import { StudioPreview } from "./StudioPreview";
import { BatteryItemsPreview } from "./BatteryItemsPreview";
import { BeatTheClockConfig, BeatTheClockPreview } from "./BeatTheClockConfig";
import { QualityEligibility } from "./QualityEligibility";
import { StudioPreFlightGate } from "./StudioPreFlightGate";

/**
 * Study Studio BUILDER (epic #87, build 4/5). Pick a paradigm → configure the
 * study spec → read the live preview → clear the pre-flight gate → launch.
 *
 * The GATE is the REAL one: every keystroke recomputes `runStudioPreFlight`
 * (→ `preFlightCheck` in @senu/core) over the current form, so the checklist and
 * the Launch button's disabled state are driven by the same validator the server
 * re-runs at launch. The UI never re-implements a check. On launch the server is
 * the authority — it recomputes the gate and refuses a blocked spec (the client
 * verdict is never trusted).
 *
 * DESIGN: The Festival Ledger — warm paper, ink, mono+tnum, 4px radius, no
 * shadows. §9: passing checks are ink, blocks are amber/error, green is reserved
 * for confirmed participant money only (never used here).
 */

/** The Phase-1 paradigm catalogue: Guess the Price is active; the rest are
 * coming-soon (disabled), shown so the operator sees the roadmap. */
const PARADIGMS: {
  id: string;
  name: string;
  metric: string;
  active: boolean;
}[] = [
  {
    id: GUESS_THE_PRICE_TEMPLATE_V1.id,
    name: GUESS_THE_PRICE_TEMPLATE_V1.name,
    metric: GUESS_THE_PRICE_TEMPLATE_V1.metric,
    active: true,
  },
  {
    // Counter-Intuition Battery (epic #98): a multi-A/B-item battery — selectable,
    // switches the form into battery mode (curated item preview, Bonferroni power).
    id: COUNTER_INTUITION_BATTERY_TEMPLATE_V1.id,
    name: COUNTER_INTUITION_BATTERY_TEMPLATE_V1.name,
    metric: COUNTER_INTUITION_BATTERY_TEMPLATE_V1.metric,
    active: true,
  },
  {
    // Beat the Clock (epic #111/#115): a single-session timed-deal A/B — selectable,
    // switches the form into Beat-the-Clock mode (per-arm presentation levers, payout
    // firewall, deal pool, power-gated pre-flight).
    id: BEAT_THE_CLOCK_TEMPLATE_V1.id,
    name: BEAT_THE_CLOCK_TEMPLATE_V1.name,
    metric: BEAT_THE_CLOCK_TEMPLATE_V1.metric,
    active: true,
  },
  { id: "family_feud.v1", name: "Family Feud", metric: "conversion", active: false },
  {
    id: "deal_or_no_deal.v1",
    name: "Deal or No Deal",
    metric: "retention",
    active: false,
  },
];

export function StudioBuilder() {
  const [form, setForm] = useState<StudioForm>(DEFAULT_STUDIO_FORM);
  const [launching, setLaunching] = useState(false);
  const [launchNote, setLaunchNote] = useState<
    { kind: "ok" | "err"; text: string } | null
  >(null);

  const battery = isBatteryForm(form);
  const btc = isBtcForm(form);

  // Recompute the spec + the REAL gate on every form change. The gate is dispatched
  // by paradigm (`runPreFlightForForm` → battery `preFlightCheckBattery` or the
  // single-outcome `preFlightCheck`), the SAME dispatch the server launch re-runs —
  // pure + cheap, so deriving it on render is the single source of truth (no
  // duplicated check state to drift). The GTP spec is only built for the GTP preview.
  const spec = useMemo(() => buildSpecFromForm(form), [form]);
  const preflight = useMemo(() => runPreFlightForForm(form), [form]);

  // The DERIVED required N for the current paradigm, from the SAME core helper the
  // gate's power check enforces (`requiredBatterySampleSize` Bonferroni-corrected
  // for the battery, else `requiredSampleSize`). Displayed next to the power inputs
  // and used to prefill the panel-size fields — the UI never re-derives the math.
  const recommended = useMemo(() => recommendedSampleSize(form), [form]);

  function set<K extends keyof StudioForm>(key: K, value: StudioForm[K]) {
    setLaunchNote(null);
    setForm((f) => ({ ...f, [key]: value }));
  }

  function setNum<K extends keyof StudioForm>(key: K, raw: string) {
    const n = Number(raw);
    if (Number.isNaN(n)) return;
    set(key, n as StudioForm[K]);
  }

  /** Prefill BOTH panel-size fields to the derived required N. The fields stay
   * editable afterward — this replaces the silent static 800 default with a visible
   * derived target, computed from the SAME validator helper that gates the launch.
   * A no-op when the power inputs are out of range (required N is undefined) — the
   * gate's checklist surfaces the real reason instead. */
  function useRecommendedN() {
    const n = recommended.requiredN;
    if (n === null) return;
    setLaunchNote(null);
    setForm((f) => ({ ...f, plannedN: n, reachableN: n }));
  }

  async function launch() {
    // The client preview already shows the gate; the server is the authority.
    setLaunching(true);
    setLaunchNote(null);
    try {
      const res = await fetch("/api/operator/studio", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(form),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.ok && json?.launched) {
        // PR 5/5: the server re-verified the gate and PERSISTED the spec — a real
        // study + study_specs row are written and live.
        setLaunchNote({
          kind: "ok",
          text: `Launched (server-verified). Study ${json.studyId} · spec ${json.specId} (v${json.version}) is live — the first-party runtime renders from it.`,
        });
      } else if (res.status === 422) {
        setLaunchNote({
          kind: "err",
          text: "Server refused the launch: a pre-flight check is blocking. Fix the blocking rows above.",
        });
      } else {
        setLaunchNote({
          kind: "err",
          text: `Launch failed (${res.status}): ${json?.errors?.join("; ") ?? json?.reason ?? "unknown error"}`,
        });
      }
    } catch (err) {
      setLaunchNote({
        kind: "err",
        text: `Launch request failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setLaunching(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {/* 1 — PARADIGM PICKER */}
      <div className="form-card" style={{ maxWidth: "none" }}>
        <div className="section-label" style={{ marginTop: 0 }}>
          Paradigm
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {PARADIGMS.map((p) => {
            const selected = p.active && form.templateId === p.id;
            return (
              <button
                key={p.id}
                type="button"
                className="btn"
                data-testid={`paradigm-${p.id}`}
                data-selected={selected ? "true" : "false"}
                disabled={!p.active}
                aria-pressed={selected}
                onClick={() => p.active && set("templateId", p.id)}
                style={{
                  flexDirection: "column",
                  alignItems: "flex-start",
                  height: "auto",
                  padding: "10px 12px",
                  borderColor: selected ? "var(--senu-ink)" : undefined,
                }}
              >
                <span style={{ fontWeight: 600 }}>{p.name}</span>
                <span
                  className="mono"
                  style={{ fontSize: 9.5, color: "var(--senu-ink-faint)" }}
                >
                  {p.active ? p.metric : "coming soon"}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 2 — SPEC FORM + LIVE PREVIEW + GATE (two columns) */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
          gap: 16,
          alignItems: "start",
        }}
      >
        <div className="form-card" style={{ maxWidth: "none" }}>
          {btc ? (
            // BEAT THE CLOCK: the manipulation is the treatment arm's PRESENTATION
            // lever over the curated deal pool. The deals + payout window are the
            // arm-invariant ground truth (the firewall); the author tunes the lever,
            // payout bounds, and session — never a per-arm payout. Authored in the
            // dedicated BeatTheClockConfig below; the shared randomization/power knobs
            // still apply.
            <BeatTheClockConfig form={form} set={set} setNum={setNum} />
          ) : battery ? (
            // BATTERY MODE: the 6 items are CODE-OWNED (the template's trust root),
            // not authored here (configurator-not-generator). There is no per-arm
            // anchor / intro-copy to author; the manipulation IS each curated item's
            // control-vs-treatment copy. The shared knobs below (randomization, power)
            // still apply to every item.
            <div
              data-testid="battery-mode-banner"
              className="mono"
              style={{
                fontSize: 11,
                lineHeight: 1.6,
                color: "var(--senu-ink-muted)",
                marginTop: 0,
                marginBottom: 4,
              }}
            >
              Counter-Intuition Battery — 6 hand-vetted items (curated below). The
              items are code-owned and not editable here; you set the shared
              randomization, power, and comprehension knobs.
            </div>
          ) : (
            <>
              <div className="section-label" style={{ marginTop: 0 }}>
                Manipulation (urgent arm)
              </div>
              <div className="field">
                <label htmlFor="anchorLabel">Price anchor (urgent arm)</label>
                <input
                  id="anchorLabel"
                  data-testid="field-anchorLabel"
                  value={form.anchorLabel}
                  onChange={(e) => set("anchorLabel", e.target.value)}
                  placeholder="₹2,999"
                />
                <div className="hint">
                  the anchor shown before the buy decision in the manipulation arm;
                  the baseline (calm) arm shows none.
                </div>
              </div>
            </>
          )}

          <div className="section-label">Randomization</div>
          <div className="form-row">
            <div className="field">
              <label htmlFor="baselineShare">
                {battery
                  ? "Control share (per item)"
                  : btc
                    ? "Control share"
                    : "Baseline (calm) share"}
              </label>
              <input
                id="baselineShare"
                data-testid="field-baselineShare"
                type="number"
                step="0.05"
                min="0.05"
                max="0.95"
                value={form.baselineShare}
                onChange={(e) => setNum("baselineShare", e.target.value)}
              />
              <div className="hint">
                {battery
                  ? "treatment gets the remainder, per item (sums to 1)."
                  : btc
                    ? "treatment gets the remainder (sums to 1)."
                    : "urgent gets the remainder (sums to 1)."}
              </div>
            </div>
            <div className="field">
              <label htmlFor="blockSize">Block size</label>
              <input
                id="blockSize"
                data-testid="field-blockSize"
                type="number"
                step="1"
                min="1"
                value={form.blockSize}
                onChange={(e) => setNum("blockSize", e.target.value)}
              />
              <div className="hint">participants per randomization block.</div>
            </div>
          </div>

          <div className="section-label">Power</div>
          <div className="form-row">
            <div className="field">
              <label htmlFor="mde">MDE</label>
              {btc ? (
                // Beat the Clock's CONTINUOUS primary (`earnedPaise`, Experiment 2) is
                // sized on a two-sample MEAN test, so its MDE is a MEAN DIFFERENCE in
                // PAISE (`btcMeanMdePaise`), not the proportion `mde`.
                <input
                  id="mde"
                  data-testid="field-mde"
                  type="number"
                  step="50"
                  min="1"
                  value={form.btcMeanMdePaise}
                  onChange={(e) => setNum("btcMeanMdePaise", e.target.value)}
                />
              ) : (
                <input
                  id="mde"
                  data-testid="field-mde"
                  type="number"
                  step="0.01"
                  min="0.01"
                  max="0.99"
                  value={form.mde}
                  onChange={(e) => setNum("mde", e.target.value)}
                />
              )}
              <div className="hint">
                {btc
                  ? "mean ₹ difference to detect, in PAISE (e.g. 450 = ₹4.50)."
                  : "absolute risk difference to detect."}
              </div>
            </div>
            <div className="field">
              <label htmlFor="alpha">Alpha</label>
              <input
                id="alpha"
                data-testid="field-alpha"
                type="number"
                step="0.01"
                min="0.001"
                max="0.5"
                value={form.alpha}
                onChange={(e) => setNum("alpha", e.target.value)}
              />
              <div className="hint">significance level (e.g. 0.05).</div>
            </div>
          </div>
          <div className="form-row">
            <div className="field">
              <label htmlFor="plannedN">Planned N</label>
              <input
                id="plannedN"
                data-testid="field-plannedN"
                type="number"
                step="1"
                min="1"
                value={form.plannedN}
                onChange={(e) => setNum("plannedN", e.target.value)}
              />
              <div className="hint">preregistered total sample size.</div>
            </div>
            <div className="field">
              <label htmlFor="reachableN">Reachable panel N</label>
              <input
                id="reachableN"
                data-testid="field-reachableN"
                type="number"
                step="1"
                min="1"
                value={form.reachableN}
                onChange={(e) => setNum("reachableN", e.target.value)}
              />
              <div className="hint">panel size actually reachable for this study.</div>
            </div>
          </div>

          {/* PANEL-SIZE AUTO-FILL (all paradigms): the DERIVED required N, from the
              SAME core helper the gate's power check enforces — Bonferroni-corrected
              (α/k over the k items) for the battery, the single-comparison power calc
              otherwise. Displaying + prefilling from the validator's own figure keeps
              the target visible (not a silent static 800) and impossible to drift. */}
          <div
            data-testid="recommended-n"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              marginTop: 4,
              padding: "8px 10px",
              border: "1px solid var(--senu-hairline)",
              borderRadius: "var(--senu-r-admin)",
              background: "var(--senu-surface-sunk)",
            }}
          >
            <div
              className="mono tnum"
              style={{ fontSize: 11, color: "var(--senu-ink-muted)", lineHeight: 1.5 }}
            >
              needs ≥{" "}
              <span data-testid="recommended-n-value" style={{ color: "var(--senu-ink)", fontWeight: 600 }}>
                {recommended.requiredN ?? "—"}
              </span>{" "}
              completions
              {recommended.bonferroniK !== undefined
                ? ` (Bonferroni α/${recommended.bonferroniK}, ${recommended.bonferroniK} items)`
                : ""}
            </div>
            <button
              type="button"
              className="btn"
              data-testid="use-recommended-n"
              onClick={useRecommendedN}
              // Disabled when the power inputs are out of range (no derived N to
              // prefill) — the gate's checklist explains why; this isn't the place.
              disabled={recommended.requiredN === null}
              style={{ height: "auto", padding: "5px 10px", fontSize: 11 }}
            >
              use recommended
            </button>
          </div>

          {!battery && !btc && (
            <>
              <div className="section-label">Participant copy</div>
              <div className="field">
                <label htmlFor="copy">Intro copy (linted for demand cues)</label>
                <input
                  id="copy"
                  data-testid="field-copy"
                  value={form.copyStrings.join(" ")}
                  onChange={(e) =>
                    set("copyStrings", e.target.value ? [e.target.value] : [])
                  }
                />
                <div className="hint">
                  avoid leading phrases (“most people”, “the right answer”) — the
                  gate lints for demand cues.
                </div>
              </div>
            </>
          )}

          <div className="section-label">Comprehension</div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label
              htmlFor="comprehension"
              style={{ display: "flex", alignItems: "center", gap: 8, textTransform: "none", letterSpacing: 0 }}
            >
              <input
                id="comprehension"
                data-testid="field-comprehension"
                type="checkbox"
                checked={form.hasComprehensionCheck}
                onChange={(e) => set("hasComprehensionCheck", e.target.checked)}
                style={{ width: "auto", height: "auto" }}
              />
              <span style={{ fontSize: 11 }}>
                Include the pre-trial comprehension check (build #7 gate)
              </span>
            </label>
          </div>

          {/* Allow repeat participants (#121) — general study option, every paradigm.
              Default OFF (one completion per participant). When on, the same
              participant may play again; the arm stays STICKY per participant so a
              between-subject A/B is never contaminated within-subject. */}
          <div className="section-label" style={{ marginTop: 16 }}>
            Participation
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label
              htmlFor="allowRepeat"
              style={{ display: "flex", alignItems: "center", gap: 8, textTransform: "none", letterSpacing: 0 }}
            >
              <input
                id="allowRepeat"
                data-testid="field-allow-repeat"
                type="checkbox"
                checked={form.allowRepeatParticipants}
                onChange={(e) =>
                  set("allowRepeatParticipants", e.target.checked)
                }
                style={{ width: "auto", height: "auto" }}
              />
              <span style={{ fontSize: 11 }}>Allow repeat participants</span>
            </label>
            <div className="hint" style={{ marginTop: 6, fontSize: 10 }}>
              By default each participant can complete this study once. Enable to
              let the same participant play again (e.g. a recurring weekly game).
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN — live preview + quality eligibility + the real pre-flight gate */}
        <div style={{ display: "grid", gap: 16 }}>
          {battery ? (
            <BatteryItemsPreview form={form} />
          ) : btc ? (
            <BeatTheClockPreview form={form} />
          ) : (
            <StudioPreview form={form} spec={spec} />
          )}
          {/* Quality-as-eligibility (epic #115) — every paradigm. The author sets a
              per-dimension minimum on the respondent quality vector; the launch
              persists it as the study's targeting spec, which gates WHO is eligible
              to take the study (mean ≥ θ ∧ nEff ≥ 3 per required dim). Quality
              determines eligibility, never a post-hoc rank. */}
          <QualityEligibility form={form} set={set} />
          <StudioPreFlightGate
            result={preflight}
            onLaunch={launch}
            launching={launching}
            launchNote={launchNote}
          />
        </div>
      </div>
    </div>
  );
}
