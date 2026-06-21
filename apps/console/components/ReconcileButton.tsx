"use client";

import { useState } from "react";

/**
 * "Run reconcile" action (build #5 / #4). POSTs /api/operator/reconcile (operator
 * session-gated), which runs the durable payout sweep — swept `created` payouts
 * are processed, `processing` payouts polled to terminal + settled. Reloads on
 * success so the table reflects the new states.
 */
export function ReconcileButton() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setMsg(null);
    const res = await fetch("/api/operator/reconcile", { method: "POST" });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.ok) {
      setMsg(
        `swept ${json.swept ?? 0} · polled ${json.polled ?? 0} · settled ${json.settled ?? 0}`,
      );
      setTimeout(() => window.location.reload(), 600);
      return;
    }
    setMsg("reconcile failed");
    setBusy(false);
  }

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
      {msg && (
        <span
          className="mono"
          style={{ fontSize: 11, color: "var(--senu-ink-faint)" }}
        >
          {msg}
        </span>
      )}
      <button className="btn btn-primary" onClick={run} disabled={busy}>
        <span className="arrow">↻</span> {busy ? "Reconciling…" : "Run reconcile"}
      </button>
    </div>
  );
}
