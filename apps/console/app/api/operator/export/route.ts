import { randomBytes } from "node:crypto";
import { getBehaviorSchema } from "@senu/core";
import { requireOperatorApi } from "../../../../lib/auth";
import { panelExportSaltBase } from "../../../../lib/env";
import { operatorRepo, panelExportRepo } from "../../../../lib/stores";
import {
  handleEnvelopeExport,
  handlePanelExport,
  parseEnvelopeQuery,
  parseExportQuery,
} from "./handler.js";

/**
 * Operator export API. GET an anonymized dataset for a study, ready for hand-off
 * to Sidira. Operator-gated EXACTLY like the other operator routes
 * (`requireOperatorApi` → 401 default-deny). Runs on Node (needs pg + crypto).
 *
 * Two kinds (default `panel`, backward-compatible):
 *   • `kind=panel` (build #9) — demographics + quality, CSV or JSON:
 *       ?study=<id>[&format=csv|json][&coarsen=date|week][&k=N]
 *   • `kind=envelope` (senu.export.v1) — the panel rows PLUS a schema-validated
 *     `behavior` block, JSON only:
 *       ?study=<id>&kind=envelope&schema=<behavior_schema_id>[&coarsen=date|week][&k=N]
 *
 * The pure pipeline: gather raw rows (db repo, minimized SELECT) → anonymize +
 * suppress (core) → serialize. No raw PII is ever selected or emitted; sub-k
 * demographic cells are dropped (A7 / DPDP). For the envelope, the raw payload is
 * read only to be projected onto a declared schema, never emitted.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Per-export salt (A7): base secret + study + a fresh per-run CSPRNG nonce. The
 * nonce makes every run a NON-JOINABLE token space; the secret base keeps tokens
 * non-reversible. */
function deriveExportSalt(studyId: string): string {
  const runNonce = randomBytes(16).toString("hex");
  return `${panelExportSaltBase()}:${studyId}:${runNonce}`;
}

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

  const kind = url.searchParams.get("kind") ?? "panel";
  if (kind !== "panel" && kind !== "envelope") {
    return Response.json(
      {
        ok: false,
        reason: "invalid",
        errors: [`kind must be 'panel' or 'envelope', got '${kind}'`],
      },
      { status: 400 },
    );
  }

  // ENVELOPE (senu.export.v1) — JSON, behavior-carrying.
  if (kind === "envelope") {
    const parsed = parseEnvelopeQuery(url.searchParams);
    if (!parsed.ok) {
      return Response.json(
        { ok: false, reason: "invalid", errors: parsed.errors },
        { status: 400 },
      );
    }

    // 404 on an unknown study (don't leak a generic empty export for a typo).
    const study = await operatorRepo().getStudy(studyId);
    if (!study) {
      return Response.json({ ok: false, reason: "not_found" }, { status: 404 });
    }

    // The behavior schema is a property of the STUDY (its task type), resolved
    // server-side — never caller-supplied — so the payload can't be projected
    // through the wrong codebook. Refuse if none is bound (or it's no longer
    // registered); the panel CSV export stays available regardless.
    const schemaId = study.behaviorSchemaId;
    if (!schemaId || !getBehaviorSchema(schemaId)) {
      return Response.json(
        {
          ok: false,
          reason: "no_behavior_schema",
          error:
            "this study has no registered behavior schema bound; set studies.behaviorSchemaId to enable the envelope export",
        },
        { status: 409 },
      );
    }

    const rawRows = await panelExportRepo().listRawEnvelopeRows(
      studyId,
      schemaId,
    );
    const out = handleEnvelopeExport(
      studyId,
      rawRows,
      deriveExportSalt(studyId),
      parsed.query,
    );
    return new Response(out.body, {
      status: out.status,
      headers: { "content-type": out.contentType, "cache-control": "no-store" },
    });
  }

  // PANEL (build #9) — CSV/JSON, demographics + quality only.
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
    return Response.json({ ok: false, reason: "not_found" }, { status: 404 });
  }

  const rawRows = await panelExportRepo().listRawPanelRows(studyId);
  const out = handlePanelExport(
    studyId,
    rawRows,
    deriveExportSalt(studyId),
    parsed.query,
  );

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
