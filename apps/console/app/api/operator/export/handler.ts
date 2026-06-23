import {
  buildPanelExport,
  buildSenuExportEnvelope,
  getBehaviorSchema,
  panelRowsToCsv,
  MINIMUM_SUPPRESSION_K,
  PANEL_EXPORT_VERSION,
  type BuildEnvelopeOptions,
  type BuildPanelOptions,
  type PanelExportResult,
  type RawEnvelopeRow,
  type RawPanelRow,
  type SenuExportEnvelope,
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

/** Parse the shared `coarsen` + `k` params (used by both export kinds). Pushes
 * any validation errors onto `errors`; returns the parsed values (`k` undefined
 * when unset). `k` is a privacy FLOOR — it may only be raised, never lowered. */
function parseCoarsenK(
  params: URLSearchParams,
  errors: string[],
): { coarsen: TimeCoarsening; k?: number } {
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
      // Reject a sub-floor value outright so the operator gets clear feedback
      // (the core also clamps up as defense-in-depth). (build #9 codex CRITICAL)
      errors.push(
        `k cannot be below the privacy floor of ${MINIMUM_SUPPRESSION_K}, got ${n}`,
      );
    } else {
      k = n;
    }
  }

  // exactOptionalPropertyTypes: only include `k` when actually set.
  return k === undefined ? { coarsen } : { coarsen, k };
}

/** Parse + validate the panel export query params, defaulting safely. */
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

  const { coarsen, k } = parseCoarsenK(params, errors);

  if (errors.length) return { ok: false, errors };
  const query: ExportQuery =
    k === undefined ? { format, coarsen } : { format, coarsen, k };
  return { ok: true, query };
}

export interface EnvelopeQuery {
  /** The registered behavior schema id to project each payload through. */
  schema: string;
  coarsen: TimeCoarsening;
  k?: number;
}

/**
 * Parse + validate the `senu.export.v1` envelope query. `schema` is REQUIRED and
 * must resolve in the core behavior-schema registry (so the operator gets a clean
 * 400 instead of the builder throwing). The envelope is always JSON — no
 * `format` param. Shares `coarsen`/`k` parsing + the k privacy floor with panel.
 */
export function parseEnvelopeQuery(
  params: URLSearchParams,
):
  | { ok: true; query: EnvelopeQuery }
  | { ok: false; errors: string[] } {
  const errors: string[] = [];

  const schema = params.get("schema");
  if (!schema) {
    errors.push("?schema=<behavior_schema_id> is required for kind=envelope");
  } else if (!getBehaviorSchema(schema)) {
    errors.push(`unknown behavior schema '${schema}'`);
  }

  const { coarsen, k } = parseCoarsenK(params, errors);

  if (errors.length || !schema) return { ok: false, errors };
  const query: EnvelopeQuery =
    k === undefined ? { schema, coarsen } : { schema, coarsen, k };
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

export interface EnvelopeHandlerResult {
  status: number;
  body: string;
  contentType: string;
  /** The built envelope (for the route to log the meta / tests to assert). */
  envelope: SenuExportEnvelope;
}

/**
 * Run the `senu.export.v1` envelope export: project each row's raw payload onto
 * its declared behavior schema and wrap the k-anonymized panel rows. JSON only.
 * The `exportSalt` MUST be a per-export secret (same contract as the panel path).
 */
export function handleEnvelopeExport(
  studyId: string,
  rawRows: RawEnvelopeRow[],
  exportSalt: string,
  query: EnvelopeQuery,
): EnvelopeHandlerResult {
  const generatedAt = new Date().toISOString().slice(0, 10);
  const opts: BuildEnvelopeOptions =
    query.k === undefined
      ? { exportSalt, timeCoarsening: query.coarsen, generatedAt }
      : { exportSalt, k: query.k, timeCoarsening: query.coarsen, generatedAt };

  const envelope = buildSenuExportEnvelope(rawRows, opts);
  // The route's studyId is authoritative — correct even for a 0-row study, where
  // the core cannot derive it from the (empty) row set.
  envelope.meta.studyId = studyId;

  return {
    status: 200,
    contentType: "application/json; charset=utf-8",
    body: JSON.stringify({ ok: true, ...envelope }),
    envelope,
  };
}
