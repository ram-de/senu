import {
  buildPanelExport,
  panelRowsToCsv,
  MINIMUM_SUPPRESSION_K,
  PANEL_EXPORT_VERSION,
  type BuildPanelOptions,
  type PanelExportResult,
  type RawPanelRow,
  type TimeCoarsening,
} from "@senu/core";

/**
 * Panel-export handler (build #9), operator side. PURE w.r.t. IO: it takes the
 * already-gathered raw rows + the resolved export salt + parsed query options and
 * produces the response payload (CSV or JSON) + headers. The route wires auth,
 * the db repo, and the secret salt around it; this is unit-testable with no DB.
 *
 * Output formats:
 *   • `format=csv` (DEFAULT) — the panel data hand-off file, with a filename so a
 *     browser download lands `senu-panel-<study>-<date>.csv`.
 *   • `format=json` — `{ ok, version, manifest, rows }`, the same anonymized rows
 *     plus the suppression manifest, for programmatic ingestion.
 *
 * Query options: `?format=csv|json`, `?coarsen=date|week`, `?k=<int>` (raise the
 * k-anonymity threshold; a value below the privacy floor of `MINIMUM_SUPPRESSION_K`
 * is rejected — k can only be raised, never lowered).
 */

export type ExportFormat = "csv" | "json";

export interface ExportQuery {
  format: ExportFormat;
  coarsen: TimeCoarsening;
  /** Optional k override; undefined ⇒ core default (5). */
  k?: number;
}

/** Parse + validate the export query params, defaulting safely. */
export function parseExportQuery(
  params: URLSearchParams,
):
  | { ok: true; query: ExportQuery }
  | { ok: false; errors: string[] } {
  const errors: string[] = [];

  const rawFormat = params.get("format");
  let format: ExportFormat = "csv";
  if (rawFormat !== null) {
    if (rawFormat === "csv" || rawFormat === "json") format = rawFormat;
    else errors.push(`format must be 'csv' or 'json', got '${rawFormat}'`);
  }

  const rawCoarsen = params.get("coarsen");
  let coarsen: TimeCoarsening = "date";
  if (rawCoarsen !== null) {
    if (rawCoarsen === "date" || rawCoarsen === "week") coarsen = rawCoarsen;
    else errors.push(`coarsen must be 'date' or 'week', got '${rawCoarsen}'`);
  }

  let k: number | undefined;
  const rawK = params.get("k");
  if (rawK !== null) {
    const n = Number(rawK);
    if (!Number.isInteger(n) || n < 1) {
      errors.push(`k must be a positive integer, got '${rawK}'`);
    } else if (n < MINIMUM_SUPPRESSION_K) {
      // k is a privacy FLOOR — it may only be raised, never lowered. Reject a
      // sub-floor value outright so the operator gets clear feedback (the core
      // also clamps up as defense-in-depth). (build #9 codex CRITICAL)
      errors.push(
        `k cannot be below the privacy floor of ${MINIMUM_SUPPRESSION_K}, got ${n}`,
      );
    } else {
      k = n;
    }
  }

  if (errors.length) return { ok: false, errors };
  // Only include `k` when set (exactOptionalPropertyTypes: absent ≠ undefined).
  const query: ExportQuery = k === undefined ? { format, coarsen } : { format, coarsen, k };
  return { ok: true, query };
}

export interface ExportHandlerResult {
  status: number;
  /** The serialized body (CSV text or JSON string). */
  body: string;
  contentType: string;
  /** Set for a CSV download; absent for JSON. */
  filename?: string;
  /** The transform result (for the route to log the manifest / tests to assert). */
  result?: PanelExportResult;
}

function csvFilename(studyId: string, version: string): string {
  const date = new Date().toISOString().slice(0, 10);
  // Keep the study id short + filesystem-safe in the filename.
  const safeStudy = studyId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 12) || "study";
  return `senu-panel-${safeStudy}-${version}-${date}.csv`;
}

/**
 * Run the export: anonymize the raw rows and serialize. The `exportSalt` MUST be
 * a per-export secret (the route derives it from a configured base secret + the
 * study + a run nonce) so tokens are non-reversible and non-joinable across runs.
 */
export function handlePanelExport(
  studyId: string,
  rawRows: RawPanelRow[],
  exportSalt: string,
  query: ExportQuery,
): ExportHandlerResult {
  const opts: BuildPanelOptions =
    query.k === undefined
      ? { exportSalt, timeCoarsening: query.coarsen }
      : { exportSalt, k: query.k, timeCoarsening: query.coarsen };

  const result = buildPanelExport(rawRows, opts);

  if (query.format === "json") {
    return {
      status: 200,
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({
        ok: true,
        version: PANEL_EXPORT_VERSION,
        studyId,
        manifest: result.manifest,
        rows: result.rows,
      }),
      result,
    };
  }

  // CSV (default) — the panel hand-off file.
  return {
    status: 200,
    contentType: "text/csv; charset=utf-8",
    body: panelRowsToCsv(result.rows),
    filename: csvFilename(studyId, PANEL_EXPORT_VERSION),
    result,
  };
}
