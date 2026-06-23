import { z } from "zod";
import { requireOperatorApi } from "../../../../../lib/auth";
import { operatorRepo } from "../../../../../lib/stores";
import { bigintSafeStringify } from "../handler.js";
import { handleDeleteStudy, handleEditStudy } from "./editHandler.js";

// Operator study EDIT / DELETE API (#68) — the lifecycle's edit + delete-if-empty
// legs, integrity-gated SERVER-SIDE in the repo's one transaction (keyed on the
// study's live completion count; pairs with the #66 lock). PATCH edits an
// existing study (all fields optional; rupees → paise like create); after ≥1
// completion the frozen fields are rejected and the cap is raise-only. DELETE
// removes a study only when it has zero completions. Operator session-gated
// (build #5). Runs on Node (needs pg).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ studyId: string }> },
): Promise<Response> {
  const auth = await requireOperatorApi();
  if (!auth.ok) return auth.response;

  const { studyId } = await ctx.params;
  // Validate the path param as a UUID before the repo (mirrors the lock route) —
  // a malformed id is a 400, not a DB uuid-cast 500.
  if (!z.string().uuid().safeParse(studyId).success) {
    return Response.json({ ok: false, reason: "invalid" }, { status: 400 });
  }

  // A malformed JSON body is a 400 — NOT silently coerced to `{}` (which, since
  // every edit field is optional, would no-op and falsely report 200 success).
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return Response.json(
      { ok: false, reason: "invalid", errors: ["malformed JSON body"] },
      { status: 400 },
    );
  }
  const { status, body } = await handleEditStudy(studyId, raw, operatorRepo());

  // A 200 body carries bigint paise (`pricePaise`/`bonusPaise`); both
  // `Response.json` and `JSON.stringify` throw on a BigInt. Serialize via the
  // bigint-safe stringifier so a successful edit never 500s on the way back.
  return new Response(bigintSafeStringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export async function DELETE(
  _request: Request,
  ctx: { params: Promise<{ studyId: string }> },
): Promise<Response> {
  const auth = await requireOperatorApi();
  if (!auth.ok) return auth.response;

  const { studyId } = await ctx.params;
  if (!z.string().uuid().safeParse(studyId).success) {
    return Response.json({ ok: false, reason: "invalid" }, { status: 400 });
  }

  const { status, body } = await handleDeleteStudy(studyId, operatorRepo());
  return Response.json(body, { status });
}
