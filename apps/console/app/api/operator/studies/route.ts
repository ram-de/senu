import { enqueueNewStudyAlerts } from "@senu/core";
import { createDb, createNotificationStore, seedDemo } from "@senu/db";
import { requireOperatorApi } from "../../../../lib/auth";
import { operatorRepo } from "../../../../lib/stores";
import { bigintSafeStringify, handleCreateStudy } from "./handler.js";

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

  // Build #8: fan out opt-in WhatsApp "new study available" alerts. This is the
  // create/activate TRIGGER — but kept OFF the operator's critical path: we ONLY
  // enqueue `pending` outbox rows (idempotent via the unique index), never send
  // inline. A separate drain (POST /api/notifications/drain) does the sending.
  // A fan-out failure must not fail study creation, so it's best-effort here; the
  // durable outbox + a re-runnable drain are the real guarantee.
  if (url && body.ok) {
    try {
      await enqueueNewStudyAlerts(
        body.study.id,
        createNotificationStore(createDb(url)),
      );
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[studies] new-study alert fan-out failed:", err);
    }
  }

  // `body.study` carries bigint paise (`pricePaise`/`bonusPaise`); both
  // `Response.json` and `JSON.stringify` throw on a BigInt. Serialize via the
  // bigint-safe stringifier so a successful insert never 500s on the way back
  // (the old throw 500'd post-insert → the operator retried into duplicates).
  return new Response(bigintSafeStringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Idempotently ensure the Phase-1 ledger accounts (+ demo study) exist. */
async function seedDemoAccounts(url: string): Promise<void> {
  await seedDemo(createDb(url));
}
