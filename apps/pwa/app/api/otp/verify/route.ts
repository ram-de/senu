import { hashPii, normalizeIndianPhone, verifyOtp } from "@senu/core";
import { otpSalt, piiSalt } from "../../../../lib/env";
import { setSessionCookie } from "../../../../lib/session";
import { otpProvider, otpStore } from "../../../../lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/otp/verify {phone, code} — constant-time verify, enforcing expiry +
 * max attempts. On success, establish a `verified`-stage participant session
 * (signed httpOnly cookie) so onboarding binds to the proven phone, not a body
 * field.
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

  await setSessionCookie({ stage: "verified", phone: phoneE164 });
  return Response.json({ ok: true });
}
