import { formatPaise, getEarnings, isPaid } from "@senu/core";
import { getSession } from "../../../lib/session";
import { taskStore } from "../../../lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/earnings — the passbook (DESIGN §6 component 4). Lists every verified
 * completion with its payout state + the running totals.
 *
 * PAYOUT-GREEN RULE (§9): `totalConfirmed` counts ONLY `paid` money — that is the
 * figure the client may render in payout-green. `totalEarned` (paid + in-flight)
 * is rendered in ink. Each entry exposes `confirmed` so the client never re-derives
 * the green rule; a `created`/`processing` row shows "on its way", not green.
 */
export async function GET(): Promise<Response> {
  const session = await getSession();
  if (!session || session.stage !== "participant" || !session.participantId) {
    return Response.json(
      { ok: false, reason: "no_participant_session" },
      { status: 401 },
    );
  }

  const earnings = await getEarnings(session.participantId, taskStore());

  return Response.json({
    ok: true,
    totalEarnedPaise: Number(earnings.totalEarnedPaise),
    totalEarnedFormatted: formatPaise(Number(earnings.totalEarnedPaise)),
    totalConfirmedPaise: Number(earnings.totalConfirmedPaise),
    totalConfirmedFormatted: formatPaise(Number(earnings.totalConfirmedPaise)),
    entries: earnings.entries.map((e) => ({
      completionId: e.completionId,
      studyTitle: e.studyTitle,
      amountPaise: Number(e.amountPaise),
      amountFormatted: formatPaise(Number(e.amountPaise)),
      verifiedAt: e.verifiedAt.toISOString(),
      payoutState: e.payoutState,
      confirmed: isPaid(e.payoutState),
      utr: e.utr,
      // Build #7: the effort-bonus leg, honestly. `confirmed` (payout-green
      // eligible, §9) is ONLY true when the bonus actually settled (`paid`); a
      // held/created/processing bonus is ink, never green. `held` reads "pending
      // review", a released-but-unpaid bonus reads "on its way".
      bonus: e.bonus
        ? {
            amountPaise: Number(e.bonus.amountPaise),
            amountFormatted: formatPaise(Number(e.bonus.amountPaise)),
            payoutState: e.bonus.payoutState,
            confirmed: isPaid(e.bonus.payoutState),
            held: e.bonus.payoutState === "held",
            utr: e.bonus.utr,
          }
        : null,
    })),
  });
}
