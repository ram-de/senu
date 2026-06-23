import { clearSessionCookie } from "../../../../lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/auth/signout — clear the participant session cookie. Idempotent: it
 * succeeds whether or not a session was present. The client redirects to `/`
 * (the splash) after a successful response. No body is required.
 */
export async function POST(): Promise<Response> {
  await clearSessionCookie();
  return Response.json({ ok: true });
}
