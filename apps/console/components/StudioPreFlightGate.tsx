"use client";

import type { PreFlightCheck, PreFlightResult } from "@senu/core/studio";

/**
 * The Study Studio PRE-FLIGHT GATE checklist (epic #87, build 4/5). Renders the
 * `PreFlightResult` that `preFlightCheck` (@senu/core) returns — one row per
 * check — and exposes the launch button whose `disabled` is driven by
 * `result.blocked`. The checks are NEVER re-implemented here; this component only
 * displays the computed checklist and gates the button on its verdict.
 *
 * DESIGN §9 (critical): a PASSING check renders INK, never green. Green
 * (payout-green) is reserved for confirmed participant money only. A passing row
 * is ink with an ink check-mark; a BLOCKING row uses error red. Lime is never a
 * fill here.
 */
export function StudioPreFlightGate({
  result,
  onLaunch,
  launching,
  launchNote,
}: {
  result: PreFlightResult;
  onLaunch: () => void;
  launching: boolean;
  /** Optional inline note shown under the button after a launch attempt. */
  launchNote?: { kind: "ok" | "err"; text: string } | null;
}) {
  const passCount = result.checks.filter((c) => c.status === "pass").length;
  return (
    <div className="form-card" data-testid="preflight-gate">
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          marginBottom: 12,
        }}
      >
        <div className="section-label" style={{ margin: 0 }}>
          Pre-flight gate
        </div>
        <div
          className="mono tnum"
          style={{ fontSize: 11, color: "var(--senu-ink-faint)" }}
          data-testid="preflight-summary"
        >
          {passCount}/{result.checks.length} passing
          {result.blocked ? " · BLOCKED" : ""}
        </div>
      </div>

      <ul
        style={{ listStyle: "none", margin: 0, padding: 0 }}
        data-testid="preflight-list"
      >
        {result.checks.map((c) => (
          <CheckRow key={c.id} check={c} />
        ))}
      </ul>

      <button
        type="button"
        className="btn btn-primary"
        style={{ marginTop: 16, width: "100%", justifyContent: "center" }}
        disabled={result.blocked || launching}
        onClick={onLaunch}
        data-testid="launch-button"
      >
        {launching
          ? "Launching…"
          : result.blocked
            ? "Fix blocking checks to launch"
            : "Launch study"}
      </button>

      {launchNote && (
        <div
          data-testid="launch-note"
          className="mono"
          style={{
            marginTop: 10,
            fontSize: 11,
            lineHeight: 1.5,
            color:
              launchNote.kind === "err"
                ? "var(--senu-error)"
                : "var(--senu-ink-muted)",
          }}
        >
          {launchNote.text}
        </div>
      )}
    </div>
  );
}

/** One checklist row. §9: a `pass` is INK (never green); a `block` is error red. */
function CheckRow({ check }: { check: PreFlightCheck }) {
  const blocked = check.status === "block";
  return (
    <li
      data-testid={`check-${check.id}`}
      data-status={check.status}
      style={{
        display: "flex",
        gap: 10,
        padding: "9px 0",
        borderBottom: "1px solid var(--senu-hairline)",
      }}
    >
      <span
        aria-hidden
        className="mono"
        style={{
          flex: "0 0 auto",
          width: 16,
          fontSize: 12,
          // §9: passing mark is INK, never payout-green. Blocking mark is error.
          color: blocked ? "var(--senu-error)" : "var(--senu-ink)",
        }}
      >
        {blocked ? "✕" : "✓"}
      </span>
      <div style={{ minWidth: 0 }}>
        <div
          style={{
            fontFamily: "var(--senu-font-mono)",
            fontSize: 12,
            // §9: a passing label is INK; a blocking label is error red.
            color: blocked ? "var(--senu-error)" : "var(--senu-ink)",
            fontWeight: blocked ? 600 : 500,
          }}
        >
          {check.label}
        </div>
        <div
          style={{
            fontFamily: "var(--senu-font-mono)",
            fontSize: 10.5,
            lineHeight: 1.5,
            marginTop: 2,
            color: blocked ? "var(--senu-error)" : "var(--senu-ink-faint)",
          }}
        >
          {check.detail}
        </div>
      </div>
    </li>
  );
}
