import {
  InMemoryQueue,
  type BonusOperatorDeps,
  type CostAccountIds,
} from "@senu/core";
import {
  createBonusReviewStore,
  createDb,
  createPayoutStore,
  type SenuDatabase,
} from "@senu/db";

/**
 * Wiring for the operator effort-bonus actions (build #7): PayoutStore (the money
 * state machine), the BonusReviewStore (audit + queue flag), the queue (enqueue
 * an approved bonus so the reconciler settles it), and the cost/payout-liability
 * accounts the bonus cost txn recognizes against. Runs on Node (needs pg).
 */

let cachedDb: SenuDatabase | null = null;
function getDb(): SenuDatabase {
  if (cachedDb) return cachedDb;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  cachedDb = createDb(url);
  return cachedDb;
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

function costAccounts(): CostAccountIds {
  return {
    cost: requireEnv("SENU_LEDGER_COST_ACCOUNT_ID"),
    payout: requireEnv("SENU_LEDGER_PAYOUT_ACCOUNT_ID"),
  };
}

export function buildBonusOperatorDeps(): BonusOperatorDeps {
  const db = getDb();
  return {
    payouts: createPayoutStore(db),
    reviews: createBonusReviewStore(db),
    queue: new InMemoryQueue(),
    accounts: costAccounts(),
  };
}
