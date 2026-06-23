"use client";

import { useState } from "react";

/**
 * Operator export hand-off (build #9 panel CSV + the senu.export.v1 envelope
 * wiring). ONE button with a format picker, not two buttons:
 *   - CSV · panel    → the minimization export (`format=csv`, default kind).
 *   - JSON · envelope → the schema-validated `senu.export.v1` envelope
 *                       (`kind=envelope`).
 * JSON is offered only when the study has a behavior schema bound, because the
 * envelope endpoint 409s (`no_behavior_schema`) otherwise — disabling it is
 * truthful UX, not a silent failure. Plain INK button; NEVER payout-green
 * (§9: green is confirmed participant money only).
 */
export function ExportControls({
  studyId,
  hasBehaviorSchema,
}: {
  studyId: string;
  /** True ⇒ a behavior schema is bound, so the JSON envelope export is available.
   *  False ⇒ CSV only (the envelope endpoint would 409). */
  hasBehaviorSchema: boolean;
}) {
  const [format, setFormat] = useState<"csv" | "json">("csv");

  const href =
    format === "csv"
      ? `/api/operator/export?study=${studyId}&format=csv`
      : `/api/operator/export?study=${studyId}&kind=envelope`;

  return (
    <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
      <select
        aria-label="Export format"
        data-testid="export-format"
        value={format}
        onChange={(e) => setFormat(e.target.value === "json" ? "json" : "csv")}
        style={{
          height: 38,
          padding: "0 10px",
          border: "1px solid var(--senu-hairline)",
          borderRadius: "var(--senu-r-admin)",
          background: "var(--senu-surface-sunk)",
          fontFamily: "var(--senu-font-mono)",
          fontSize: 12,
          color: "var(--senu-ink)",
        }}
      >
        <option value="csv">CSV · panel</option>
        <option value="json" disabled={!hasBehaviorSchema}>
          {hasBehaviorSchema ? "JSON · envelope" : "JSON · envelope (no schema)"}
        </option>
      </select>
      <a
        href={href}
        className="btn"
        data-testid="export-download"
        {...(format === "json"
          ? { download: `${studyId}-envelope.json` }
          : {})}
      >
        ↓ Export
      </a>
    </span>
  );
}
