"use client";

import {
  BEAT_THE_CLOCK_DEALS_V2,
  formatPaise,
  type BtcLever,
} from "@senu/core/studio";
import type { StudioForm } from "../lib/studioSpec";

/** Format a possibly-mid-edit paise value (could be a fraction / negative while the
 * operator types) without throwing — `formatPaise` asserts a safe non-negative int,
 * so coerce defensively for the DISPLAY-ONLY hint. The gate is the real validator. */
function safeFormatPaise(v: number): string {
  const n = Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
  return formatPaise(n);
}

/**
 * Beat the Clock — the CONFIG panel (epic #111/#115). Authors the treatment arm's
 * PRESENTATION lever, the arm-invariant payout window, the session duration, and
 * surfaces the curated deal pool. It does NOT author the GTP anchor or the battery
 * items; those branches live in `StudioBuilder`.
 *
 * THE LEVER IS PRESENTATION-ONLY (the payout firewall): every control here changes
 * what the participant SEES (sort order, timer style, savings pill, urgency badge,
 * decoy) — NONE of them changes the realized ₹. The realized payout is
 * `clamp(sum(claimed deal values), min, max)`, computed server-side from the deal
 * pool, INDEPENDENT of the arm. The deal values + payout window are arm-invariant
 * (one set for both arms); the author cannot give an arm its own payout/deal values
 * (there is no such field — the spec's `BtcArm` carries only a `lever`).
 *
 * DESIGN: The Festival Ledger — warm paper, ink, mono+tnum, §9 ink-not-green
 * (passing/neutral state is INK; payout-green is reserved for confirmed money only).
 * No new tokens are introduced — it reuses the existing form-card / field / section-
 * label / hint / btn vocabulary the rest of the Studio uses.
 */

/** A single segmented toggle row (two presentation options for one lever knob). The
 * §9 selected state is INK-bordered, never green. */
function LeverToggle({
  label,
  hint,
  value,
  options,
  onChange,
  testid,
}: {
  label: string;
  hint: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (next: string) => void;
  testid: string;
}) {
  return (
    <div className="field">
      <label style={{ textTransform: "none", letterSpacing: 0 }}>{label}</label>
      <div style={{ display: "flex", gap: 8 }} data-testid={testid}>
        {options.map((o) => {
          const selected = value === o.value;
          return (
            <button
              key={o.value}
              type="button"
              className="btn"
              data-testid={`${testid}-${o.value}`}
              data-selected={selected ? "true" : "false"}
              aria-pressed={selected}
              onClick={() => onChange(o.value)}
              style={{
                flex: 1,
                justifyContent: "center",
                height: "auto",
                padding: "7px 10px",
                fontSize: 11,
                borderColor: selected ? "var(--senu-ink)" : undefined,
                fontWeight: selected ? 600 : 400,
              }}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      <div className="hint">{hint}</div>
    </div>
  );
}

export function BeatTheClockConfig({
  form,
  set,
  setNum,
}: {
  form: StudioForm;
  set: <K extends keyof StudioForm>(key: K, value: StudioForm[K]) => void;
  setNum: <K extends keyof StudioForm>(key: K, raw: string) => void;
}) {
  const lever = form.btcTreatmentLever;

  /** Patch one field of the treatment lever (presentation-only — never a payout). */
  function setLever(patch: Partial<BtcLever>) {
    set("btcTreatmentLever", { ...lever, ...patch });
  }

  return (
    <>
      <div
        data-testid="btc-mode-banner"
        className="mono"
        style={{
          fontSize: 11,
          lineHeight: 1.6,
          color: "var(--senu-ink-muted)",
          marginTop: 0,
          marginBottom: 4,
        }}
      >
        Beat the Clock — a 5-minute timed session over a curated deal pool. The
        control arm runs a neutral presentation; the treatment arm runs the lever
        you set below. The lever is presentation-only — it never changes the ₹ a
        participant earns (the payout firewall).
      </div>

      <div className="section-label" style={{ marginTop: 0 }}>
        Treatment lever (presentation only)
      </div>
      <LeverToggle
        label="Feed sort (H1)"
        hint="value = sort by ₹ descending; efficiency = sort by ₹-per-second. Presentation only — the deal values are unchanged."
        value={lever.sortMode}
        options={[
          { value: "value", label: "value (₹)" },
          { value: "efficiency", label: "efficiency (₹/s)" },
        ]}
        onChange={(v) => setLever({ sortMode: v as BtcLever["sortMode"] })}
        testid="btc-sortMode"
      />
      <LeverToggle
        label="Timer style (H2)"
        hint="calm = neutral baseline; loud = large pulsing red 'Hurry!' timer. The clock runs the same length either way."
        value={lever.timerStyle}
        options={[
          { value: "calm", label: "calm" },
          { value: "loud", label: "loud" },
        ]}
        onChange={(v) => setLever({ timerStyle: v as BtcLever["timerStyle"] })}
        testid="btc-timerStyle"
      />

      <div className="field" style={{ marginBottom: 8 }}>
        <label
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            textTransform: "none",
            letterSpacing: 0,
          }}
        >
          <input
            type="checkbox"
            data-testid="btc-savingsFraming"
            checked={lever.savingsFraming === true}
            onChange={(e) =>
              setLever({ savingsFraming: e.target.checked || undefined })
            }
            style={{ width: "auto", height: "auto" }}
          />
          <span style={{ fontSize: 11 }}>
            Savings framing (E2): show a “Save ₹X” pill + enlarged ₹ value
          </span>
        </label>
        <div className="hint">
          a presentation reframe — the underlying value is identical.
        </div>
      </div>

      <div className="section-label">Payout firewall (arm-invariant)</div>
      <div className="form-row">
        <div className="field">
          <label htmlFor="btcMinPaise">Floor (paise)</label>
          <input
            id="btcMinPaise"
            data-testid="field-btcMinPaise"
            type="number"
            step="100"
            min="0"
            value={form.btcMinPaise}
            onChange={(e) => setNum("btcMinPaise", e.target.value)}
          />
          <div className="hint">
            guaranteed floor — {safeFormatPaise(form.btcMinPaise)}.
          </div>
        </div>
        <div className="field">
          <label htmlFor="btcMaxPaise">Cap (paise)</label>
          <input
            id="btcMaxPaise"
            data-testid="field-btcMaxPaise"
            type="number"
            step="100"
            min="1"
            value={form.btcMaxPaise}
            onChange={(e) => setNum("btcMaxPaise", e.target.value)}
          />
          <div className="hint">cap — {safeFormatPaise(form.btcMaxPaise)}.</div>
        </div>
      </div>
      <div
        className="mono"
        style={{
          fontSize: 10.5,
          lineHeight: 1.5,
          color: "var(--senu-ink-faint)",
          marginTop: -4,
          marginBottom: 8,
        }}
      >
        realized ₹ = clamp(sum of claimed deal values, floor, cap) — same for BOTH
        arms (the lever cannot move it).
      </div>

      <div className="section-label">Session</div>
      <div className="field">
        <label htmlFor="btcSessionDurationS">Duration (seconds)</label>
        <input
          id="btcSessionDurationS"
          data-testid="field-btcSessionDurationS"
          type="number"
          step="30"
          min="1"
          value={form.btcSessionDurationS}
          onChange={(e) => setNum("btcSessionDurationS", e.target.value)}
        />
        <div className="hint">
          the deal pool collectively costs far more time than the session allows, so
          every claim is a real opportunity-cost decision (default 300 = 5 minutes).
        </div>
      </div>
    </>
  );
}

/**
 * Beat the Clock — the curated DEAL POOL preview (the right column on the BTC
 * paradigm). The pool is the template's TRUST ROOT (the server-side payout reads it,
 * the lever only re-orders/decorates it), so it is shown READ-ONLY here — value/time
 * are the arm-invariant ground truth, not author-tunable per study in v1. §9: ₹
 * values render INK (a deal value is not confirmed participant money).
 */
export function BeatTheClockPreview({ form }: { form: StudioForm }) {
  const pool = BEAT_THE_CLOCK_DEALS_V2;
  const totalTimeS = pool.reduce((s, d) => s + d.timeCostS, 0);
  const overByS = totalTimeS - form.btcSessionDurationS;
  return (
    <div className="form-card" data-testid="btc-preview" style={{ maxWidth: "none" }}>
      <div className="section-label" style={{ marginTop: 0 }}>
        Deal pool (curated · arm-invariant)
      </div>
      <div
        className="mono"
        style={{
          fontSize: 10.5,
          lineHeight: 1.5,
          color: "var(--senu-ink-faint)",
          marginBottom: 8,
        }}
      >
        {pool.length} deals · total claim time {totalTimeS}s vs session{" "}
        {form.btcSessionDurationS}s ({overByS > 0 ? `+${overByS}s over` : "FITS — no opportunity cost"}). The
        feed is re-sorted/decorated by the arm; values + times are the same for both.
      </div>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {pool.map((d) => (
          <li
            key={d.id}
            data-testid={`btc-deal-${d.id}`}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              padding: "7px 0",
              borderBottom: "1px solid var(--senu-hairline)",
            }}
          >
            <span aria-hidden style={{ fontSize: 16, width: 22 }}>
              {d.emoji}
            </span>
            <span style={{ flex: 1, fontSize: 12 }}>{d.name.en}</span>
            <span
              className="mono tnum"
              style={{ fontSize: 11, color: "var(--senu-ink)" }}
            >
              {formatPaise(d.valuePaise)}
            </span>
            <span
              className="mono tnum"
              style={{ fontSize: 11, color: "var(--senu-ink-faint)", width: 44, textAlign: "right" }}
            >
              {d.timeCostS}s
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
