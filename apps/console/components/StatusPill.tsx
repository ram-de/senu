import type { PayoutState } from "@senu/core";
import { payoutStatusClass } from "../lib/format";

/**
 * Payout-state pill. Only `paid` renders payout-green (§9 — confirmed
 * participant money); in-flight states are warn-amber, terminal-unsettled
 * (failed/reversed) are error-red so they read as needing resolution.
 */
export function StatusPill({ state }: { state: PayoutState | null }) {
  const label = state ?? "—";
  return (
    <span className={"status " + payoutStatusClass(state)}>
      <span className="status-dot" />
      {label}
    </span>
  );
}
