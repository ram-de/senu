import { clearOperatorSessionCookie } from "../../../../lib/operatorSession";

// Operator logout (build #5). Clears the operator session cookie. Operator-gated
// by the middleware (you must be logged in to log out); harmless either way.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(): Promise<Response> {
  await clearOperatorSessionCookie();
  return Response.json({ ok: true }, { status: 200 });
}
