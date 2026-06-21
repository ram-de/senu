import {
  selectPayoutProvider,
  type ApplyTerminalDeps,
  type PayoutWebhookDeps,
  type ReconcileDeps,
  type SettlementAccountIds,
} from "@senu/core";
import { createDb, createPayoutStore, type SenuDatabase } from "@senu/db";

/**
 * Shared wiring for the payout state-machine routes (build #4). The payout
 * provider is env-selected (`SENU_PAYOUT_PROVIDER`) and HARD-FAILS in production
 * if real RazorpayX creds are absent — real money never runs on the dev seam in
 * prod (mirrors build #2 `requireSecret`).
 */

let cachedDb: SenuDatabase | null = null;
function getDb(): SenuDatabase {
  if (cachedDb) return cachedDb;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  cachedDb = createDb(url);
  return cachedDb;
}

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

function settlementAccounts(): SettlementAccountIds {
  return {
    payout: requireEnv("SENU_LEDGER_PAYOUT_ACCOUNT_ID"),
    cash: requireEnv("SENU_LEDGER_CASH_ACCOUNT_ID"),
  };
}

/**
 * Resolve the participant's RazorpayX fund-account handle. The raw VPA is never
 * persisted (A7); in Phase 1 a participant's fund account is created at the edge
 * and stored out-of-band. Until that wiring lands (a later build), env
 * `RAZORPAYX_FUND_ACCOUNT_ID` provides a single demo fund account so the seam is
 * exercisable; the dev provider ignores the value entirely.
 */
async function resolveFundAccountRef(_participantId: string): Promise<string> {
  return process.env.RAZORPAYX_FUND_ACCOUNT_ID ?? "fa_dev_placeholder";
}

export function buildReconcileDeps(): ReconcileDeps {
  const db = getDb();
  return {
    payouts: createPayoutStore(db),
    provider: selectPayoutProvider(),
    accounts: settlementAccounts(),
    resolveFundAccountRef,
  };
}

export function buildWebhookDeps(): PayoutWebhookDeps {
  const db = getDb();
  const deps: ApplyTerminalDeps = {
    payouts: createPayoutStore(db),
    accounts: settlementAccounts(),
  };
  return {
    ...deps,
    webhookSecret: requireEnv("RAZORPAYX_WEBHOOK_SECRET"),
  };
}
