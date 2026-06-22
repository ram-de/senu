import { type OnboardSubmission, onboardParticipant } from "@senu/core";
import { piiEncKey, piiSalt } from "../../../lib/env";
import { getSession, setSessionCookie } from "../../../lib/session";
import { onboardStore } from "../../../lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/onboard {college, type, year, city, upi_vpa, consent, dob_or_18plus}
 *
 * Requires a `verified`-stage session (the phone was proven by OTP). Validates
 * SERVER-SIDE: rejects if not 18+ or consent not given, hashes phone + VPA (A7 —
 * raw values never stored), creates the participant + consent rows, then upgrades
 * the session to `participant`.
 */
export async function POST(request: Request): Promise<Response> {
  const session = await getSession();
  if (!session) {
    return Response.json({ ok: false, reason: "no_session" }, { status: 401 });
  }
  // Onboarding requires a freshly OTP-verified session, not an already-onboarded
  // `participant` one (codex P2). A participant session re-hitting onboard would
  // otherwise fall through to DB-conflict behavior instead of a clean rejection.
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
  const submission: OnboardSubmission = {
    college: typeof b.college === "string" ? b.college : "",
    collegeType: typeof b.type === "string" ? b.type : "",
    year: typeof b.year === "number" ? b.year : Number(b.year),
    city: typeof b.city === "string" ? b.city : "",
    upiVpa: typeof b.upi_vpa === "string" ? b.upi_vpa : "",
    consent: b.consent === true,
    // The mock uses ONE combined "I am 18 or older and consent…" checkbox, so the
    // UI sends dob_or_18plus alongside consent. The 18+ flag is a HARD server-side
    // gate: an explicit `false` is NEVER overridden by consent. We only fall back
    // to the consent flag when dob_or_18plus is omitted entirely (the combined
    // control asserts both); a present-and-false value rejects.
    eighteenPlus:
      "dob_or_18plus" in b ? b.dob_or_18plus === true : b.consent === true,
    // Build #8: SEPARATE, default-off WhatsApp alert opt-in. Only an explicit
    // true opts in; the server still requires 18+ (the hard gate above) before it
    // encrypts the phone / records alert consent.
    whatsappAlertsOptIn: b.whatsapp_alerts_opt_in === true,
    lang: b.lang === "ta" ? "ta" : "en",
  };

  // Forwarded-for first hop; falls back to a marker. Used in the consent record.
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;

  const result = await onboardParticipant(
    { phoneE164: session.phone, submission, ip },
    { store: onboardStore(), piiSalt: piiSalt(), piiEncKey: piiEncKey() },
  );

  if (!result.ok) {
    if ("conflict" in result) {
      return Response.json(
        { ok: false, conflict: result.conflict },
        { status: 409 },
      );
    }
    return Response.json({ ok: false, errors: result.errors }, { status: 422 });
  }

  // Upgrade the session: now a full participant.
  await setSessionCookie({
    stage: "participant",
    phone: session.phone,
    participantId: result.participantId,
  });

  return Response.json({ ok: true, participantId: result.participantId });
}
