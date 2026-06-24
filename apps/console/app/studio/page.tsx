import { requireOperator } from "../../lib/auth";
import { ConsoleShell } from "../../components/ConsoleShell";
import { StudioBuilder } from "../../components/StudioBuilder";

/**
 * Study Studio — the founder-facing builder (epic #87, build 4/5, DESIGN §6/§9).
 * Pick a paradigm → configure the spec → live preview → clear the REAL pre-flight
 * gate (`preFlightCheck` from @senu/core) → launch (server re-validates).
 * Operator-gated: the page requires an operator session (server-side), and the
 * middleware default-denies the path on top.
 *
 * DB persistence of the authored spec is PR 5/5 (`study_specs`) — a passing gate
 * is acknowledged honestly here; nothing is written yet.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function StudioPage() {
  await requireOperator();
  return (
    <ConsoleShell
      active="/studio"
      title="Study Studio"
      sub="paradigm → spec → pre-flight → launch"
    >
      <StudioBuilder />
    </ConsoleShell>
  );
}
