"use client";

import { useState } from "react";

/**
 * The operator "study lock" toggle (close / re-open a study to NEW participants),
 * wired to the operator-gated POST API. A MUTATION — it POSTs, reloads on success,
 * and reports the result inline. Locking hides the study from the participant feed
 * and makes startTask refuse new attempts (study_locked); it NEVER touches existing
 * completions/payouts. Fully reversible: unlock re-opens it.
 */
export function StudyLockActions({
  studyId,
  locked,
}: {
  studyId: string;
  /** Current state — true = locked (closed), false = open. */
  locked: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function toggle(next: boolean) {
    const confirmText = next
      ? "Lock this study? Participants will no longer be able to start it. (You can unlock it again.)"
      : "Unlock this study? It will reappear for participants.";
    if (!window.confirm(confirmText)) return;

    setBusy(true);
    setMsg(null);
    const res = await fetch(`/api/operator/studies/${studyId}/lock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locked: next }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.ok) {
      setMsg(json.locked ? "locked" : "unlocked");
      setTimeout(() => window.location.reload(), 600);
      return;
    }
    setMsg(`failed (${json?.reason ?? res.status})`);
    setBusy(false);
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
      {locked ? (
        <button
          className="btn"
          disabled={busy}
          onClick={() => toggle(false)}
        >
          {busy ? "Unlocking…" : "Unlock"}
        </button>
      ) : (
        <button
          className="btn"
          disabled={busy}
          onClick={() => toggle(true)}
        >
          {busy ? "Locking…" : "Lock"}
        </button>
      )}
    </div>
  );
}
