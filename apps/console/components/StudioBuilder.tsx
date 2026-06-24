"use client";

import { useMemo, useState } from "react";
import { GUESS_THE_PRICE_TEMPLATE_V1 } from "@senu/core/studio";
import {
  DEFAULT_STUDIO_FORM,
  buildSpecFromForm,
  runStudioPreFlight,
  type StudioForm,
} from "../lib/studioSpec";
import { StudioPreview } from "./StudioPreview";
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

  // Recompute the spec + the REAL gate on every form change. `preFlightCheck` is
  // pure + cheap, so deriving it on render is the single source of truth (no
  // duplicated check state to drift).
  const spec = useMemo(() => buildSpecFromForm(form), [form]);
  const preflight = useMemo(() => runStudioPreFlight(form), [form]);

  function set<K extends keyof StudioForm>(key: K, value: StudioForm[K]) {
    setLaunchNote(null);
    setForm((f) => ({ ...f, [key]: value }));
  }

  function setNum<K extends keyof StudioForm>(key: K, raw: string) {
    const n = Number(raw);
    if (Number.isNaN(n)) return;
    set(key, n as StudioForm[K]);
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

          <div className="section-label">Randomization</div>
          <div className="form-row">
            <div className="field">
              <label htmlFor="baselineShare">Baseline (calm) share</label>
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
              <div className="hint">urgent gets the remainder (sums to 1).</div>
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
              <div className="hint">absolute risk difference to detect.</div>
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

          <div className="section-label">Participant copy</div>
          <div className="field">
            <label htmlFor="copy">Intro copy (linted for demand cues)</label>
            <input
              id="copy"
              data-testid="field-copy"
              value={form.copyStrings.join(" ")}
              onChange={(e) => set("copyStrings", e.target.value ? [e.target.value] : [])}
            />
            <div className="hint">
              avoid leading phrases (“most people”, “the right answer”) — the gate
              lints for demand cues.
            </div>
          </div>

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
        </div>

        {/* RIGHT COLUMN — live preview + the real pre-flight gate */}
        <div style={{ display: "grid", gap: 16 }}>
          <StudioPreview form={form} spec={spec} />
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
