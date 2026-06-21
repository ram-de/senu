import {
  findReturningParticipant,
  hashPii,
  normalizeIndianPhone,
  verifyOtp,
} from "@senu/core";
import { otpSalt, piiSalt } from "../../../../lib/env";
import { setSessionCookie } from "../../../../lib/session";
import { onboardStore, otpProvider, otpStore } from "../../../../lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/otp/verify {phone, code} — constant-time verify, enforcing expiry +
 * max attempts. On success, branch on whether the proven phone already belongs to
 * a participant (returning sign-in, PART A):
 *
 *  - RETURNING (a participant exists for this phone hash) → mint a FULL
 *    `participant`-stage session and return `{ ok: true, returning: true }`. The
 *    client routes straight to Home, skipping onboarding (which would otherwise
 *    dead-end at the duplicate-phone 409). No password — the same WhatsApp OTP is
 *    the whole auth.
 *  - NEW (no participant yet) → a `verified`-stage session as before and
 *    `{ ok: true, returning: false }`; the client runs onboarding.
 *
 * The session binds to the proven phone, not a body field. `/api/onboard` keeps
 * its duplicate-phone 409 as defense — a returning user should never reach it now.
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
    // 401 for wrong code (auth-shaped); 422 for expired/exhausted/no-code.
    const status = result.reason === "wrong_code" ? 401 : 422;
    return Response.json({ ok: false, reason: result.reason }, { status });
  }

  // Returning sign-in: does a participant already exist for this phone?
  const participantId = await findReturningParticipant(phoneE164, {
    store: onboardStore(),
    piiSalt: piiSalt(),
  });

  if (participantId) {
    // Returning — full participant session, straight to Home (no onboarding).
    await setSessionCookie({
      stage: "participant",
      phone: phoneE164,
      participantId,
    });
    return Response.json({ ok: true, returning: true });
  }

  // New phone — verified stage; the client runs onboarding.
  await setSessionCookie({ stage: "verified", phone: phoneE164 });
  return Response.json({ ok: true, returning: false });
}
