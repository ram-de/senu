import { requireOperatorApi } from "../../../../lib/auth";
import { handleStudioLaunch } from "./handler";

/**
 * Study Studio LAUNCH API (epic #87, build 4/5). POST the authored studio form →
 * the server RE-RUNS the pre-flight gate (`handleStudioLaunch` →
 * `runStudioPreFlight` → `preFlightCheck`) and refuses to launch when it blocks.
 * OPERATOR-GATED (defense in depth: the middleware default-denies the path, and
 * this also requires an operator session server-side).
 *
 * No DB here — persistence of the validated spec is PR 5/5 (`study_specs`). A
 * passing gate is acknowledged honestly (`launched: false`), never a faked write.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const auth = await requireOperatorApi();
  if (!auth.ok) return auth.response;

  const raw = await request.json().catch(() => ({}));
  const { status, body } = handleStudioLaunch(raw);
  return Response.json(body, { status });
}
