import { createDb, seedDemo } from "@senu/db";
import { requireOperatorApi } from "../../../../lib/auth";
import { operatorRepo } from "../../../../lib/stores";
import { handleCreateStudy } from "./handler.js";

// Operator study-create API (build #5). POST a study form → inserts the study
// (+ ensures the shared Phase-1 ledger accounts exist, idempotently). Operator-
// gated. Runs on Node (needs pg).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const auth = await requireOperatorApi();
  if (!auth.ok) return auth.response;

  // Ensure the shared cost/payout/cash ledger accounts exist before a study can
  // accrue against them (idempotent — a no-op once seeded).
  const url = process.env.DATABASE_URL;
  if (url) await seedDemoAccounts(url);

  const raw = await request.json().catch(() => ({}));
  const { status, body } = await handleCreateStudy(raw, operatorRepo());
  return Response.json(body, { status });
}

/** Idempotently ensure the Phase-1 ledger accounts (+ demo study) exist. */
async function seedDemoAccounts(url: string): Promise<void> {
  await seedDemo(createDb(url));
}
