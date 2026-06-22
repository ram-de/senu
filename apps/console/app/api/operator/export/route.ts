import { randomBytes } from "node:crypto";
import { requireOperatorApi } from "../../../../lib/auth";
import { panelExportSaltBase } from "../../../../lib/env";
import { operatorRepo, panelExportRepo } from "../../../../lib/stores";
import { handlePanelExport, parseExportQuery } from "./handler.js";

/**
 * Operator panel-export API (build #9). GET an anonymized panel dataset for a
 * study, ready for hand-off to Sidira's sim engine. Operator-gated EXACTLY like
 * the other operator routes (`requireOperatorApi` → 401 default-deny). Runs on
 * Node (needs pg + node:crypto).
 *
 *   GET /api/operator/export?study=<id>[&format=csv|json][&coarsen=date|week][&k=N]
 *
 * The pure pipeline: gather raw rows (db repo, minimized SELECT) → anonymize +
 * suppress (core `buildPanelExport`) → CSV/JSON (core serializer). No raw PII is
 * ever selected or emitted; sub-k demographic cells are dropped (A7 / DPDP).
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const auth = await requireOperatorApi();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const studyId = url.searchParams.get("study");
  if (!studyId) {
    return Response.json(
      { ok: false, reason: "missing_study", error: "?study=<id> is required" },
      { status: 400 },
    );
  }

  const parsed = parseExportQuery(url.searchParams);
  if (!parsed.ok) {
    return Response.json(
      { ok: false, reason: "invalid", errors: parsed.errors },
      { status: 400 },
    );
  }

  // 404 on an unknown study (don't leak a generic empty export for a typo).
  const study = await operatorRepo().getStudy(studyId);
  if (!study) {
    return Response.json(
      { ok: false, reason: "not_found" },
      { status: 404 },
    );
  }

  const rawRows = await panelExportRepo().listRawPanelRows(studyId);

  // PER-EXPORT salt (A7): base secret + study + a fresh per-run nonce. The nonce
  // makes every export run a NON-JOINABLE token space (two exports of the same
  // study can't be linked by token), while the secret base keeps the token
  // non-reversible. Bytes from a CSPRNG.
  const runNonce = randomBytes(16).toString("hex");
  const exportSalt = `${panelExportSaltBase()}:${studyId}:${runNonce}`;

  const out = handlePanelExport(studyId, rawRows, exportSalt, parsed.query);

  const headers: Record<string, string> = {
    "content-type": out.contentType,
    // The token space is single-use per export; never let a proxy/browser cache
    // an anonymized dataset hand-off.
    "cache-control": "no-store",
  };
  if (out.filename) {
    headers["content-disposition"] = `attachment; filename="${out.filename}"`;
  }

  return new Response(out.body, { status: out.status, headers });
}
