"use client";

import { useState } from "react";

/**
 * Operator admission controls (issue #42), wired to the operator-gated POST APIs.
 * MUTATIONS — they POST, report inline, and reload on success. ONBOARDING
 * ADMISSION ONLY (cap + auto-admit + manual promote) — never payment.
 *
 * Lime live-accent is allowed in the admin console; business money stays in ink.
 */

/** Per-row "Admit" button — manual concierge promotion (waitlisted → admitted). */
export function AdmitButton({ participantId }: { participantId: string }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function admit() {
    setBusy(true);
    setMsg(null);
    const res = await fetch("/api/operator/admission/promote", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ participantId }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.ok) {
      setMsg(json.promoted ? "admitted" : `no-op (${json.reason ?? "already"})`);
      setTimeout(() => window.location.reload(), 500);
      return;
    }
    setMsg(`failed (${json?.reason ?? res.status})`);
    setBusy(false);
  }

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
      {msg && (
        <span className="mono" style={{ fontSize: 11, color: "var(--senu-ink-faint)" }}>
          {msg}
        </span>
      )}
      <button className="btn btn-primary" disabled={busy} onClick={admit}>
        {busy ? "Admitting…" : "Admit"}
      </button>
    </div>
  );
}

/**
 * The cap editor + auto-admit toggle. The cap is enforced in concierge mode
 * (auto-admit OFF); flipping auto-admit ON drains the waitlist (and reports how
 * many were drained).
 */
export function AdmissionSettingsControls({
  cap,
  autoAdmit,
}: {
  cap: number;
  autoAdmit: boolean;
}) {
  const [capValue, setCapValue] = useState(String(cap));
  const [savingCap, setSavingCap] = useState(false);
  const [capMsg, setCapMsg] = useState<string | null>(null);
  const [togglingAuto, setTogglingAuto] = useState(false);
  const [autoMsg, setAutoMsg] = useState<string | null>(null);

  async function saveCap() {
    const parsed = Number(capValue);
    if (!Number.isInteger(parsed) || parsed < 0) {
      setCapMsg("enter a whole number ≥ 0");
      return;
    }
    setSavingCap(true);
    setCapMsg(null);
    const res = await fetch("/api/operator/admission/cap", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cap: parsed }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.ok) {
      setCapMsg(`cap set to ${json.cap}`);
      setTimeout(() => window.location.reload(), 500);
      return;
    }
    setCapMsg(`failed (${json?.reason ?? res.status})`);
    setSavingCap(false);
  }

  async function toggleAuto() {
    const next = !autoAdmit;
    setTogglingAuto(true);
    setAutoMsg(null);
    const res = await fetch("/api/operator/admission/auto-admit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: next }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.ok) {
      setAutoMsg(
        next
          ? `auto-admit ON — drained ${json.drained ?? 0}`
          : "auto-admit OFF",
      );
      setTimeout(() => window.location.reload(), 700);
      return;
    }
    setAutoMsg(`failed (${json?.reason ?? res.status})`);
    setTogglingAuto(false);
  }

  return (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: 24,
        alignItems: "flex-end",
        marginBottom: 20,
      }}
    >
      <div>
        <div
          className="rail-group-label"
          style={{ marginBottom: 6 }}
        >
          Admission cap
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input
            className="input mono"
            inputMode="numeric"
            value={capValue}
            onChange={(e) =>
              setCapValue(e.target.value.replace(/\D/g, "").slice(0, 7))
            }
            style={{ width: 110 }}
            aria-label="Admission cap"
          />
          <button
            className="btn"
            disabled={savingCap || capValue === String(cap)}
            onClick={saveCap}
          >
            {savingCap ? "Saving…" : "Save cap"}
          </button>
          {capMsg && (
            <span
              className="mono"
              style={{ fontSize: 11, color: "var(--senu-ink-faint)" }}
            >
              {capMsg}
            </span>
          )}
        </div>
      </div>

      <div>
        <div className="rail-group-label" style={{ marginBottom: 6 }}>
          Auto-admit {autoAdmit ? "(ON · scale mode)" : "(OFF · concierge)"}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <button
            className={autoAdmit ? "btn" : "btn btn-primary"}
            disabled={togglingAuto}
            onClick={toggleAuto}
          >
            {togglingAuto
              ? "Working…"
              : autoAdmit
                ? "Turn auto-admit OFF"
                : "Turn auto-admit ON (drain waitlist)"}
          </button>
          {autoMsg && (
            <span
              className="mono"
              style={{ fontSize: 11, color: "var(--senu-ink-faint)" }}
            >
              {autoMsg}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
