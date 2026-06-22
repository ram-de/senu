import {
  InMemoryQueue,
  type ApplyCompletionDeps,
  type LedgerAccountIds,
} from "@senu/core";
import {
  createCompletionRepo,
  createDb,
  createQualityStore,
  createVerifyDeps,
  type SenuDatabase,
} from "@senu/db";
import {
  SIGNATURE_HEADER,
  handleCompletion,
  type CompletionHandlerDeps,
} from "./handler.js";

// S2S completion webhook (ARCHITECTURE.md A1). POST only. This route is the sole
// authority that can pay or write a completion row; the participant client never
// reaches a payout path. Runs on Node (needs `pg` + node:crypto).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let cachedDb: SenuDatabase | null = null;
function getDb(): SenuDatabase {
  if (cachedDb) return cachedDb;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  cachedDb = createDb(url);
  return cachedDb;
}

// In Phase 1 there is one hardcoded Sidira study; price + ledger accounts come
// from env so no marketplace billing surface is needed (ARCHITECTURE.md scope).
function buildDeps(): CompletionHandlerDeps {
  const db = getDb();
  const apply: ApplyCompletionDeps = {
    // The completion repo's `store.transaction` now owns the ledger writes too,
    // so the whole money mutation commits atomically (P0-1).
    completion: createCompletionRepo(db),
    queue: new InMemoryQueue(),
  };
  const accounts: LedgerAccountIds = {
    cost: requireEnv("SENU_LEDGER_COST_ACCOUNT_ID"),
    payout: requireEnv("SENU_LEDGER_PAYOUT_ACCOUNT_ID"),
  };
  const verify = createVerifyDeps(db);
  return {
    verify,
    apply,
    amountPaise: BigInt(requireEnv("SENU_COMPLETION_PRICE_PAISE")),
    // Build #7: the effort-bonus (paise). Optional — absent/0 ⇒ base-only.
    bonusPaise: BigInt(process.env.SENU_COMPLETION_BONUS_PAISE ?? "0"),
    accounts,
    // #46: best-effort respondent-quality emission, post-commit. Reuses the verify
    // deps' study response-time aggregate (the same #45 distribution) so no extra
    // query path is introduced. `now` is supplied by the handler.
    quality: {
      quality: createQualityStore(db),
      getStudyResponseTimeStats: (studyId: string) =>
        verify.getStudyResponseTimeStats(studyId),
    },
  };
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

export async function POST(request: Request): Promise<Response> {
  const rawBody = await request.text();
  const signature = request.headers.get(SIGNATURE_HEADER);

  const { status, body } = await handleCompletion(
    { rawBody, signature },
    buildDeps(),
  );

  return Response.json(body, { status });
}
