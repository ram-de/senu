import { type FinalizeUpiSubmission, finalizeUpi } from "@senu/core";
import { piiEncKey, piiSalt } from "../../../../lib/env";
import { getSession, setSessionCookie } from "../../../../lib/session";
import { onboardStore } from "../../../../lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/onboard/upi {upi_vpa, consent, dob_or_18plus, whatsapp_alerts_opt_in, lang}
 *
 * The UPI step (issue #42), reached ONLY by an admitted participant whose row
 * already exists (created at the admission step). Requires an
 * `admitted_pending_upi`-stage session. Validates the UPI + consent SERVER-SIDE,
 * hashes the VPA (A7), writes it + the DPDP consent onto the existing row, and
 * upgrades the session to `participant`. A waitlisted session can't reach here
 * (it isn't `admitted_pending_upi`) — waitlisted users never supply UPI.
 */
export async function POST(request: Request): Promise<Response> {
  const session = await getSession();
  if (!session) {
    return Response.json({ ok: false, reason: "no_session" }, { status: 401 });
  }
  if (session.stage !== "admitted_pending_upi" || !session.participantId) {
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
  const submission: FinalizeUpiSubmission = {
    upiVpa: typeof b.upi_vpa === "string" ? b.upi_vpa : "",
    consent: b.consent === true,
    // The combined "18+ and consent" checkbox sends dob_or_18plus; an explicit
    // false is never overridden by consent (the same hard gate as onboarding).
    eighteenPlus:
      "dob_or_18plus" in b ? b.dob_or_18plus === true : b.consent === true,
    whatsappAlertsOptIn: b.whatsapp_alerts_opt_in === true,
    lang: b.lang === "ta" ? "ta" : "en",
  };

  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;

  const result = await finalizeUpi(
    {
      participantId: session.participantId,
      phoneE164: session.phone,
      submission,
      ip,
    },
    { store: onboardStore(), piiSalt: piiSalt(), piiEncKey: piiEncKey() },
  );

  if (!result.ok) {
    if ("conflict" in result) {
      return Response.json(
        { ok: false, conflict: result.conflict },
        { status: 409 },
      );
    }
    // The DB-boundary admitted invariant (defense-in-depth). The session gate
    // above should already prevent a non-admitted session reaching here, so this
    // is a distinct 409 (not a validation 422) if it ever fires.
    if ("reason" in result) {
      return Response.json(
        { ok: false, reason: result.reason },
        { status: 409 },
      );
    }
    return Response.json({ ok: false, errors: result.errors }, { status: 422 });
  }

  await setSessionCookie({
    stage: "participant",
    phone: session.phone,
    participantId: session.participantId,
  });

  return Response.json({ ok: true, participantId: session.participantId });
}
