import { withdrawWhatsappAlerts } from "@senu/core";
import { getSession } from "../../../../lib/session";
import { onboardStore } from "../../../../lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/alerts/withdraw — opt OUT of WhatsApp "new study" alerts (build #8).
 *
 * Requires a full `participant`-stage session (the participant withdraws their own
 * consent — the participant id comes from the session, never the body). Atomically
 * NULLs the encrypted contactable phone, sets the alert-consent withdrawnAt +
 * clears acceptedAt, and cancels any still-`pending` alerts. Idempotent. Withdrawal
 * is deliberately a single unguarded call — at least as easy as opt-in.
 */
export async function POST(): Promise<Response> {
  const session = await getSession();
  if (!session || session.stage !== "participant" || !session.participantId) {
    return Response.json({ ok: false, reason: "no_session" }, { status: 401 });
  }

  const { cancelledPending } = await withdrawWhatsappAlerts(
    session.participantId,
    { store: onboardStore() },
  );

  return Response.json({ ok: true, cancelledPending });
}
