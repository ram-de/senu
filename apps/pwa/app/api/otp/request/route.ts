import { hashPii, normalizeIndianPhone, requestOtp } from "@senu/core";
import { otpSalt, piiSalt } from "../../../../lib/env";
import { devPeekCode, otpProvider, otpStore } from "../../../../lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/otp/request {phone} — generate a 6-digit code, store the HASH +
 * expiry + attempt counter, send via the injected OtpProvider. Rate-limited per
 * phone (keyed by phone HASH; the raw phone is never persisted).
 */
export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, reason: "malformed_body" }, { status: 400 });
  }

  const phoneRaw = (body as { phone?: unknown })?.phone;
  if (typeof phoneRaw !== "string") {
    return Response.json({ ok: false, reason: "invalid_phone" }, { status: 400 });
  }

  const phoneE164 = normalizeIndianPhone(phoneRaw);
  if (!phoneE164) {
    return Response.json({ ok: false, reason: "invalid_phone" }, { status: 400 });
  }

  const phoneHash = hashPii(phoneE164, piiSalt());

  const result = await requestOtp(
    { phoneHash, phoneE164 },
    { store: otpStore(), provider: otpProvider(), otpSalt: otpSalt() },
  );

  if (!result.ok) {
    return Response.json(
      { ok: false, reason: result.reason, retryAfterS: result.retryAfterS },
      { status: 429 },
    );
  }

  // Echo the phone (normalized) so the verify screen can mask + display it. The
  // code is NEVER returned — except a dev-only convenience when explicitly on the
  // dev provider AND not production, so a tester can complete the flow.
  const devCode =
    process.env.NODE_ENV !== "production" ? devPeekCode(phoneE164) : undefined;

  return Response.json({
    ok: true,
    phone: phoneE164,
    resendInS: result.resendInS,
    ...(devCode ? { devCode } : {}),
  });
}
