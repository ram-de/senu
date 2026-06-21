import { verifyRazorpayWebhook } from "./crypto.js";
import { applyTerminalTransition, type ApplyTerminalDeps } from "./payoutService.js";
import type { TerminalPayoutState } from "./payoutService.js";

/**
 * RazorpayX payout webhook handler (build #4). Pure + IO-injected so it is
 * unit-testable with no Next.js / DB / network. `route.ts` adapts the real
 * `Request` and wires Drizzle-backed deps.
 *
 * SECURITY — the HMAC signature over the RAW body is verified FIRST (env secret).
 * An unsigned or wrong-signed webhook is rejected with 401 and can NEVER move the
 * payout state machine. We recompute over the raw bytes, not a re-serialized
 * parse.
 *
 * IDEMPOTENCY — the actual state change goes through `applyTerminalTransition`,
 * which is monotonic and replay-safe: the same event twice, or an out-of-order
 * event, is a clean no-op (never advances backward, never double-settles).
 */

export const RAZORPAY_SIGNATURE_HEADER = "x-razorpay-signature";

/** Razorpay payout webhook events → our terminal states. */
const EVENT_TO_STATE: Record<string, TerminalPayoutState> = {
  "payout.processed": "paid",
  "payout.failed": "failed",
  "payout.reversed": "reversed",
};

export interface PayoutWebhookDeps extends ApplyTerminalDeps {
  /** The Razorpay webhook secret (env: RAZORPAYX_WEBHOOK_SECRET). */
  webhookSecret: string;
}

export interface PayoutWebhookRequest {
  rawBody: string;
  signature: string | null;
}

export interface PayoutWebhookResponse {
  status: number;
  body: Record<string, unknown>;
}

interface RazorpayPayoutWebhookBody {
  event?: string;
  payload?: {
    payout?: {
      entity?: { id?: string; status?: string; utr?: string | null };
    };
  };
}

export async function handlePayoutWebhook(
  req: PayoutWebhookRequest,
  deps: PayoutWebhookDeps,
): Promise<PayoutWebhookResponse> {
  if (!req.signature) {
    return { status: 401, body: { ok: false, reason: "missing_signature" } };
  }
  if (!verifyRazorpayWebhook(deps.webhookSecret, req.rawBody, req.signature)) {
    return { status: 401, body: { ok: false, reason: "bad_signature" } };
  }

  let parsed: RazorpayPayoutWebhookBody;
  try {
    parsed = JSON.parse(req.rawBody) as RazorpayPayoutWebhookBody;
  } catch {
    return { status: 400, body: { ok: false, reason: "malformed_body" } };
  }

  const event = parsed.event;
  if (!event || !(event in EVENT_TO_STATE)) {
    // A payout event we don't act on (e.g. payout.queued / payout.initiated) or a
    // non-payout event. ACK 200 so Razorpay doesn't retry, but change nothing.
    return { status: 200, body: { ok: true, ignored: true, event: event ?? null } };
  }

  const entity = parsed.payload?.payout?.entity;
  const providerRef = entity?.id;
  if (!providerRef) {
    return { status: 400, body: { ok: false, reason: "missing_payout_id" } };
  }

  const payout = await deps.payouts.getByProviderRef(providerRef);
  if (!payout) {
    // We don't recognize this provider payout (e.g. created outside this system,
    // or the row hasn't been written yet). ACK so Razorpay stops retrying; the
    // reconciler poll will pick up a legitimate processing payout independently.
    return { status: 200, body: { ok: true, unknown_payout: true } };
  }

  const to = EVENT_TO_STATE[event] as TerminalPayoutState;
  const utr = to === "paid" ? entity?.utr ?? null : null;

  const outcome = await applyTerminalTransition(payout.id, to, utr, deps);

  return {
    status: 200,
    body: {
      ok: true,
      payoutId: payout.id,
      event,
      to,
      // `applied` on first delivery; `noop` on a replay / out-of-order event.
      outcome: outcome.status,
    },
  };
}
