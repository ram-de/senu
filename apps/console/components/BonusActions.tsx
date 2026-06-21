"use client";

import { useState } from "react";

/**
 * The two operator effort-bonus actions (build #7), wired to the operator-gated
 * POST APIs. MUTATIONS — so they POST, reload on success, and report the result
 * inline. "Approve bonus" releases a held bonus (it settles via the state
 * machine; it does NOT turn payout-green here — green is only earned on actual
 * settlement, §9). "Re-flag" pushes a clean completion back to the queue, holding
 * the unpaid bonus, never clawing back paid base money.
 *
 * Lime live-accent is allowed in the admin console; business money stays in ink.
 */
export function BonusActions({
  completionId,
  canApprove,
  canReflag,
}: {
  completionId: string;
  /** Show "Approve bonus" only when a held bonus exists for this completion. */
  canApprove: boolean;
  /** Show "Re-flag" only when there's a holdable (unpaid) bonus to gate. */
  canReflag: boolean;
}) {
  const [busy, setBusy] = useState<null | "approve" | "reflag">(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function post(path: string, kind: "approve" | "reflag") {
    setBusy(kind);
    setMsg(null);
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ completionId }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.ok) {
      setMsg(
        kind === "approve"
          ? json.released
            ? "bonus released"
            : `no-op (${json.reason ?? "already"})`
          : json.bonusHeld
            ? "bonus held"
            : `no-op (${json.reason ?? "already"})`,
      );
      setTimeout(() => window.location.reload(), 600);
      return;
    }
    setMsg(`failed (${json?.reason ?? res.status})`);
    setBusy(null);
  }

  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
      {msg && (
        <span
          className="mono"
          style={{ fontSize: 11, color: "var(--senu-ink-faint)" }}
        >
          {msg}
        </span>
      )}
      {canApprove && (
        <button
          className="btn btn-primary"
          disabled={busy !== null}
          onClick={() =>
            post("/api/operator/bonus/approve", "approve")
          }
        >
          {busy === "approve" ? "Approving…" : "Approve bonus"}
        </button>
      )}
      {canReflag && (
        <button
          className="btn"
          disabled={busy !== null}
          onClick={() => post("/api/operator/bonus/reflag", "reflag")}
        >
          {busy === "reflag" ? "Re-flagging…" : "Re-flag"}
        </button>
      )}
    </div>
  );
}
