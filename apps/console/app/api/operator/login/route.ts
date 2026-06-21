import { operatorToken } from "../../../../lib/env";
import { setOperatorSessionCookie } from "../../../../lib/operatorSession";
import { checkOperatorLogin } from "./handler.js";

// Operator login (build #5). POST a `{ token }` body (or a `token` form field);
// on a constant-time match against OPERATOR_TOKEN, mint the operator session
// cookie. UNGATED (the login surface must be reachable while unauthenticated) —
// the middleware matcher excludes it. Runs on Node (jose + cookie set).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function readToken(request: Request): Promise<string | undefined> {
  const ct = request.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) {
    const body = (await request.json().catch(() => ({}))) as {
      token?: unknown;
    };
    return typeof body.token === "string" ? body.token : undefined;
  }
  // Form post (the /login page form).
  const form = await request.formData().catch(() => null);
  const v = form?.get("token");
  return typeof v === "string" ? v : undefined;
}

export async function POST(request: Request): Promise<Response> {
  const presented = await readToken(request);
  const result = checkOperatorLogin(presented, operatorToken());
  if (!result.ok) {
    return Response.json({ ok: false, reason: result.reason }, { status: 401 });
  }
  await setOperatorSessionCookie({ operator: "operator" });
  return Response.json({ ok: true }, { status: 200 });
}
