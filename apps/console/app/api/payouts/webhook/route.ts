import { handlePayoutWebhook, RAZORPAY_SIGNATURE_HEADER } from "@senu/core";
import { buildWebhookDeps } from "../deps.js";

// RazorpayX payout webhook (build #4). POST only. Verifies the Razorpay HMAC
// signature over the RAW body, then maps payout.processed/failed/reversed to a
// terminal state transition + ledger settlement. Idempotent: a replayed event is
// a no-op. Runs on Node (needs `pg` + node:crypto).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const rawBody = await request.text();
  const signature = request.headers.get(RAZORPAY_SIGNATURE_HEADER);

  const { status, body } = await handlePayoutWebhook(
    { rawBody, signature },
    buildWebhookDeps(),
  );

  return Response.json(body, { status });
}
