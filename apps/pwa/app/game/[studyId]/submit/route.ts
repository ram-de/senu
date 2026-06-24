import {
  submitGuessThePrice,
  validateGuessThePricePersona,
  GUESS_THE_PRICE_STUDY_ID,
} from "../../../../lib/stores";
import { getSession } from "../../../../lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /game/[studyId]/submit — the Study-Studio "Guess the Price" runtime's
 * SERVER edge (epic #87, build 3/5).
 *
 * The browser plays persona → (server-assigned) arm → comprehension → trial → buy
 * and POSTs the OUTCOME here. This route is the ONLY place the HMAC secret lives:
 * it (re)assigns the arm server-side (seeded by the attempt token — the client's
 * arm, if any, is ignored), builds the EXACT canonical completion body, signs it
 * with the study's resolved secret, and records it through the real
 * `verifyCompletion` → `applyCompletion` authority. The client never holds the
 * secret, the signature, or the authority to pay.
 *
 * Requires a `participant`-stage session and only ever completes THAT
 * participant's own live attempt. The buy/keep choice never changes the payout.
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ studyId: string }> },
): Promise<Response> {
  const session = await getSession();
  if (!session || session.stage !== "participant" || !session.participantId) {
    return Response.json(
      { ok: false, reason: "no_participant_session" },
      { status: 401 },
    );
  }

  const { studyId } = await ctx.params;
  if (studyId !== GUESS_THE_PRICE_STUDY_ID) {
    // Phase 1: one Study-Studio runtime (the fixture spec). PR 5/5 generalises
    // this to a study_specs lookup keyed by studyId.
    return Response.json(
      { ok: false, reason: "unknown_study" },
      { status: 404 },
    );
  }

  let raw: Record<string, unknown>;
  try {
    raw = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ ok: false, reason: "bad_request" }, { status: 400 });
  }

  const token = raw.token;
  if (typeof token !== "string" || !token) {
    return Response.json(
      { ok: false, reason: "missing_token" },
      { status: 400 },
    );
  }

  // Validate the persona against the template's allow-lists (an off-list value
  // would be dropped at export, so it's rejected here rather than silently lost).
  const persona = validateGuessThePricePersona(raw.persona);
  if (!persona) {
    return Response.json(
      { ok: false, reason: "invalid_persona" },
      { status: 400 },
    );
  }

  if (typeof raw.bought !== "boolean") {
    return Response.json(
      { ok: false, reason: "missing_bought" },
      { status: 400 },
    );
  }
  // The RAW comprehension choice — graded SERVER-SIDE (the client cannot assert
  // its own pass). Duration is also SERVER-measured (from the recorded play-start),
  // so neither the attention nor the anti-fast-play gate trusts client JSON.
  const comprehensionChoice =
    typeof raw.comprehensionChoice === "string" ? raw.comprehensionChoice : null;

  // NOTE: the client may send an `arm` field; it is DELIBERATELY ignored. The arm
  // is (re)assigned server-side inside `submitGuessThePrice` from the token.
  const result = await submitGuessThePrice(
    { token, persona, bought: raw.bought, comprehensionChoice },
    session.participantId,
    studyId,
  );
  return Response.json(result.body, { status: result.status });
}
