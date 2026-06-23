import { getSession } from "../../../lib/session";
import { getParticipantProfile } from "../../../lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/profile — the signed-in participant's read-only profile (their
 * standing record: college, demographics, admission status, alerts opt-in,
 * member-since). Requires a `participant` session.
 *
 * PRIVACY (ARCHITECTURE.md A7): the response is a SAFE projection only. The raw
 * phone/UPI exist solely as one-way hashes and the alert number only as a
 * reversible envelope — NONE is ever returned. The alert opt-in is surfaced as a
 * boolean (`alertsOptIn`) derived in the store, never the envelope. The screen is
 * read-only — there is no toggle here (build #8 owns consent/withdrawal).
 */
export async function GET(): Promise<Response> {
  const session = await getSession();
  if (!session || session.stage !== "participant" || !session.participantId) {
    return Response.json(
      { ok: false, reason: "no_participant_session" },
      { status: 401 },
    );
  }

  const profile = await getParticipantProfile(session.participantId);
  if (!profile) {
    return Response.json(
      { ok: false, reason: "participant_not_found" },
      { status: 404 },
    );
  }

  return Response.json({ ok: true, profile });
}
