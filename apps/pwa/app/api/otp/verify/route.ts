import { hashPii, normalizeIndianPhone, verifyOtp } from "@senu/core";
import { otpSalt, piiSalt } from "../../../../lib/env";
import { setSessionCookie } from "../../../../lib/session";
import { admissionStore, otpProvider, otpStore } from "../../../../lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/otp/verify {phone, code} — constant-time verify, enforcing expiry +
 * max attempts. On success, branch on whether the proven phone already belongs to
 * a participant, and on that participant's ADMISSION state (issue #42):
 *
 *  - NEW phone (no participant) → `verified`-stage session; client runs the
 *    demographics (admission) step. Response: { ok, returning: false }.
 *  - RETURNING `waitlisted` → `waitlisted`-stage session; client shows the
 *    waitlist screen. Response: { ok, returning: true, status: "waitlisted",
 *    waitlistPosition }.
 *  - RETURNING admitted but NO UPI yet (promoted from the waitlist, or left mid-
 *    onboarding) → `admitted_pending_upi`-stage session; client resumes at the UPI
 *    step. Response: { ok, returning: true, status: "admitted_pending_upi" }.
 *  - RETURNING fully onboarded (admitted + UPI) → `participant`-stage session,
 *    straight to Home. Response: { ok, returning: true, status: "participant" }.
 *
 * The session binds to the proven phone, not a body field.
 */
export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, reason: "malformed_body" }, { status: 400 });
  }

  const phoneRaw = (body as { phone?: unknown })?.phone;
  const code = (body as { code?: unknown })?.code;
  if (typeof phoneRaw !== "string" || typeof code !== "string") {
    return Response.json({ ok: false, reason: "invalid_input" }, { status: 400 });
  }

  const phoneE164 = normalizeIndianPhone(phoneRaw);
  if (!phoneE164) {
    return Response.json({ ok: false, reason: "invalid_phone" }, { status: 400 });
  }

  const phoneHash = hashPii(phoneE164, piiSalt());

  const result = await verifyOtp(
    { phoneHash, code },
    { store: otpStore(), provider: otpProvider(), otpSalt: otpSalt() },
  );

  if (!result.ok) {
    const status = result.reason === "wrong_code" ? 401 : 422;
    return Response.json({ ok: false, reason: result.reason }, { status });
  }

  // Returning sign-in: does a participant already exist, and in what admission
  // state? (issue #42 — dedup + resume by phone hash.)
  const existing = await admissionStore().getAdmissionByPhoneHash(phoneHash);

  if (!existing) {
    // New phone — verified stage; the client runs the demographics step.
    await setSessionCookie({ stage: "verified", phone: phoneE164 });
    return Response.json({ ok: true, returning: false });
  }

  if (existing.status === "waitlisted") {
    await setSessionCookie({
      stage: "waitlisted",
      phone: phoneE164,
      participantId: existing.participantId,
    });
    return Response.json({
      ok: true,
      returning: true,
      status: "waitlisted",
      waitlistPosition: existing.waitlistPosition,
    });
  }

  if (!existing.hasUpi) {
    // Admitted (incl. promoted-from-waitlist) but no UPI yet → resume at UPI.
    await setSessionCookie({
      stage: "admitted_pending_upi",
      phone: phoneE164,
      participantId: existing.participantId,
    });
    return Response.json({
      ok: true,
      returning: true,
      status: "admitted_pending_upi",
    });
  }

  // Fully onboarded — straight to Home.
  await setSessionCookie({
    stage: "participant",
    phone: phoneE164,
    participantId: existing.participantId,
  });
  return Response.json({ ok: true, returning: true, status: "participant" });
}
