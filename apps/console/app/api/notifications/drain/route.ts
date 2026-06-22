import { drainNotifications } from "@senu/core";
import { requireOperatorApi } from "../../../../lib/auth";
import { buildDrainDeps } from "../deps.js";

// WhatsApp "new study" alert DRAIN (build #8). Processes `pending` outbox rows:
// re-checks each participant's CURRENT alert consent + encrypted phone at send
// time (opt-out may have raced), decrypts the contactable number (AAD-bound to
// the participant), and sends via the selected provider — marking each row
// `sent` / `failed` / `cancelled`. Operator-gated; runs on Node (needs pg). The
// decrypted phone is never logged.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(): Promise<Response> {
  const auth = await requireOperatorApi();
  if (!auth.ok) return auth.response;

  const result = await drainNotifications(buildDrainDeps());
  return Response.json({ ok: true, ...result }, { status: 200 });
}
