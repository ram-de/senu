import { formatPaise, getTaskStatus, isPaid } from "@senu/core";
import { getSession } from "../../../../lib/session";
import { taskStore } from "../../../../lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/tasks/status?token=…
 *
 * The runner polls this after returning from the task (DESIGN §8.1: "checking
 * your work…" → resolved). Returns the attempt status + whether a verified
 * completion exists + the payout state. A spoofed return can never fabricate a
 * completion — only the S2S HMAC webhook writes one.
 *
 * `paid` is the ONLY state that earns payout-green (§9); `created`/`processing`
 * are "money on its way". The boolean `confirmed` is surfaced so the client never
 * has to re-derive the green rule.
 */
export async function POST(request: Request): Promise<Response> {
  return handle(request);
}
export async function GET(request: Request): Promise<Response> {
  return handle(request);
}

async function handle(request: Request): Promise<Response> {
  const session = await getSession();
  if (!session || session.stage !== "participant" || !session.participantId) {
    return Response.json(
      { ok: false, reason: "no_participant_session" },
      { status: 401 },
    );
  }

  const token = new URL(request.url).searchParams.get("token");
  if (!token) {
    return Response.json({ ok: false, reason: "missing_token" }, { status: 400 });
  }

  const result = await getTaskStatus(token, session.participantId, taskStore());
  if (!result.ok) {
    return Response.json({ ok: false, reason: result.reason }, { status: 404 });
  }

  const s = result.status;
  return Response.json({
    ok: true,
    attemptStatus: s.attemptStatus,
    completed: s.completed,
    payoutState: s.payoutState,
    // The ONLY field the client may render in payout-green (§9).
    confirmed: isPaid(s.payoutState),
    amountPaise: s.amountPaise === null ? null : Number(s.amountPaise),
    amountFormatted:
      s.amountPaise === null ? null : formatPaise(Number(s.amountPaise)),
  });
}
