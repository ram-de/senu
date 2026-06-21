import { NextResponse, type NextRequest } from "next/server";
// Import from the @senu/core ./session SUBPATH (jose only), NOT the barrel: the
// barrel pulls in crypto.ts → node:crypto, which the edge runtime can't bundle.
import { OPERATOR_SESSION_COOKIE, verifyOperatorSession } from "@senu/core/session";
import { isOperatorGated } from "./lib/authPolicy";

/**
 * Edge gate for the operator console (build #5). Redirects an unauthenticated
 * browser to /login for every operator-gated path. The S2S webhooks
 * (/api/complete, /api/payouts/webhook) and the login surface are exempt via
 * `isOperatorGated`, and are also excluded from the matcher below so they never
 * pay the middleware cost. jose verifies the HS256 session on the edge runtime.
 *
 * This is the FIRST line of the gate; pages additionally call `requireOperator`
 * and APIs call `requireOperatorApi` server-side (defense in depth, and so a
 * missing matcher can never silently un-gate a page).
 */

function operatorSecret(): string {
  const v = process.env.SENU_OPERATOR_SESSION_SECRET;
  if (v) return v;
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "SENU_OPERATOR_SESSION_SECRET must be set in production (no insecure fallback)",
    );
  }
  return "dev-only-insecure-operator-session-secret-change-me";
}

export async function middleware(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;
  if (!isOperatorGated(pathname)) return NextResponse.next();

  const token = request.cookies.get(OPERATOR_SESSION_COOKIE)?.value;
  const session = token
    ? await verifyOperatorSession(token, operatorSecret())
    : null;

  if (session) return NextResponse.next();

  // API callers get a clean 401; browsers get a redirect to /login.
  if (pathname.startsWith("/api/")) {
    return NextResponse.json(
      { ok: false, reason: "no_operator_session" },
      { status: 401 },
    );
  }
  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  // Gate everything EXCEPT the S2S webhooks, the self-authenticated cron reconcile
  // route, the login API, Next internals, and static assets. Those routes carry
  // their own HMAC / bearer token and must stay reachable without an operator
  // session (kept in sync with isOperatorGated / SELF_AUTHENTICATED_ROUTES).
  matcher: [
    "/((?!api/complete|api/payouts/webhook|api/payouts/reconcile|api/operator/login|_next/static|_next/image|favicon.ico).*)",
  ],
};
