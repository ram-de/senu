import { type DemographicsSubmission, admitParticipant } from "@senu/core";
import { piiSalt } from "../../../lib/env";
import { getSession, setSessionCookie } from "../../../lib/session";
import { admissionStore } from "../../../lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/onboard {college, type, year, city, lang}
 *
 * The ADMISSION step (issue #42). Requires a `verified`-stage session (the phone
 * was proven by OTP). Validates the demographics SERVER-SIDE, then runs the
 * ATOMIC capacity gate:
 *
 *  - admitted  → the participant row is created `admitted`; the session upgrades
 *    to `admitted_pending_upi` and the client continues to the UPI step (as
 *    today). Response: { ok, status: "admitted" }.
 *  - waitlisted → the participant row is created `waitlisted` (NO UPI collected);
 *    the session upgrades to `waitlisted` and the client shows the waitlist
 *    screen. Response: { ok, status: "waitlisted", waitlistPosition }.
 *
 * NO UPI/consent is collected here — that's deferred to /api/onboard/upi for an
 * admitted participant. A returning phone resumes its existing decision (dedup).
 * This governs ONBOARDING ADMISSION ONLY — never payment.
 */
export async function POST(request: Request): Promise<Response> {
  const session = await getSession();
  if (!session) {
    return Response.json({ ok: false, reason: "no_session" }, { status: 401 });
  }
  // Admission requires a freshly OTP-verified session (not an already-decided
  // one). A non-verified session re-hitting admission is a clean 409.
  if (session.stage !== "verified") {
    return Response.json(
      { ok: false, reason: "wrong_session_stage" },
      { status: 409 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, reason: "malformed_body" }, { status: 400 });
  }

  const b = body as Record<string, unknown>;
  const demographics: DemographicsSubmission = {
    college: typeof b.college === "string" ? b.college : "",
    collegeType: typeof b.type === "string" ? b.type : "",
    year: typeof b.year === "number" ? b.year : Number(b.year),
    city: typeof b.city === "string" ? b.city : "",
    lang: b.lang === "ta" ? "ta" : "en",
  };

  const result = await admitParticipant(
    { phoneE164: session.phone, demographics },
    { store: admissionStore(), piiSalt: piiSalt() },
  );

  if (!result.ok) {
    return Response.json({ ok: false, errors: result.errors }, { status: 422 });
  }

  const { participantId, status, waitlistPosition } = result.result;

  if (status === "admitted") {
    await setSessionCookie({
      stage: "admitted_pending_upi",
      phone: session.phone,
      participantId,
    });
    return Response.json({ ok: true, status: "admitted" });
  }

  // Waitlisted — defer UPI; carry the participant id so a returning user resumes.
  await setSessionCookie({
    stage: "waitlisted",
    phone: session.phone,
    participantId,
  });
  return Response.json({ ok: true, status: "waitlisted", waitlistPosition });
}
