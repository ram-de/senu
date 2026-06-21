/**
 * Payout reconciler CLI (build #6 — the durable backbone, no new infra).
 *
 * Sweeps `created` payouts with no provider ref and processes them, then polls
 * `processing` payouts and applies terminal states + ledger settlement.
 * Idempotent + re-runnable; safe to run on a cron (e.g. every minute) alongside
 * the webhook. The webhook is the fast path; this is the durable guarantee.
 *
 * Run: `pnpm --filter @senu/console reconcile`
 *   env: DATABASE_URL, SENU_PAYOUT_PROVIDER, SENU_LEDGER_PAYOUT_ACCOUNT_ID,
 *        SENU_LEDGER_CASH_ACCOUNT_ID (+ RAZORPAYX_* when provider=razorpayx).
 */
import { reconcilePayouts } from "@senu/core";
import { buildReconcileDeps } from "../app/api/payouts/deps.js";

async function main(): Promise<void> {
  const result = await reconcilePayouts(buildReconcileDeps());
  // eslint-disable-next-line no-console
  console.log(
    `[reconcile] swept=${result.swept} polled=${result.polled} ` +
      `settled=${result.settled} failed=${result.failed} reversed=${result.reversed}`,
  );
}

main().then(
  () => process.exit(0),
  (err) => {
    // eslint-disable-next-line no-console
    console.error("[reconcile] failed:", err);
    process.exit(1);
  },
);
