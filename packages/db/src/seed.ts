/**
 * Phase-1 demo seed (idempotent).
 *
 * Inserts the ONE hardcoded Sidira study — **"Split the Loot"** — plus the two
 * ledger accounts (`cost`, `payout`) that `applyCompletion` debits/credits on a
 * verified completion (ARCHITECTURE.md A4 / completionService P0-1). Phase 1 has
 * no marketplace billing surface (ARCHITECTURE.md scope), so the study + accounts
 * are seeded, not created via an onboarding flow.
 *
 * STUDY TYPE — `experiment`, Mode A (DESIGN §7.3): Split the Loot self-randomizes
 * inside the task (decisionlab.click) and DECLARES its arm back in the completion
 * payload's `arm` field. Senu does NOT assign the arm; the attempt is issued with
 * `arm = null` and the value is validated against `armValues` (`A` / `B`) only at
 * completion time. That is why token issuance (build #3) leaves `arm` null.
 *
 * SECRET — `hmacSecretRef` names an env var (`SPLIT_THE_LOOT_HMAC`); the secret
 * material itself is NEVER stored in the row (A1). `createVerifyDeps` resolves it
 * from `process.env[ref]` at completion time.
 *
 * Idempotency — keyed by the study's stable `name` and each ledger account's
 * (book, name) pair; re-running the seed is a no-op (no duplicates), so it is safe
 * to run on every deploy. Run with `pnpm --filter @senu/db db:seed`.
 */
import { eq } from "drizzle-orm";
import { createDb, type SenuDatabase } from "./client.js";
import { ledgerAccounts, studies } from "./schema.js";

/** Stable identity of the demo study — the idempotency key for re-seeding. */
export const DEMO_STUDY_NAME = "Split the Loot";

/** Env var name that holds the demo study's HMAC secret (the REF, not the secret). */
export const DEMO_HMAC_SECRET_REF = "SPLIT_THE_LOOT_HMAC";

/** Default per-completion BASE payout: ₹50 = 5000 paise (DESIGN §7.2). The base
 * auto-releases on a clean completion (build #7). */
export const DEMO_PRICE_PAISE = 5000n;

/**
 * Default discretionary EFFORT-BONUS: ₹20 = 2000 paise (build #7, DESIGN §7.1
 * "₹30 base + up to ₹20 bonus" — we keep the existing ₹50 base and add a ₹20
 * bonus on top so the demo study exercises the gated bonus leg). Auto-releases on
 * a clean + quality-ok completion; withheld to the operator on a flagged one.
 */
export const DEMO_BONUS_PAISE = 2000n;

/**
 * The Phase-1 ledger accounts (A4):
 *  - `cost`   — the expense Senu recognizes per completion.
 *  - `payout` — the liability owed to the participant until paid.
 *  - `cash`   — the cash / bank-out source money leaves from when a payout
 *               settles (build #4). The payout state machine debits the payout
 *               liability and credits this account on `paid`, and unwinds the
 *               liability against it on `failed`/`reversed` so the books balance.
 */
export const LEDGER_ACCOUNT_SEEDS = [
  { book: "cost" as const, name: "Sidira study cost" },
  { book: "payout" as const, name: "Participant payout liability" },
  { book: "cash" as const, name: "RazorpayX cash / bank-out" },
];

export interface SeedResult {
  studyId: string;
  costAccountId: string;
  payoutAccountId: string;
  cashAccountId: string;
  /** True when this run inserted the study (false on a re-seed). */
  studyCreated: boolean;
}

/**
 * Insert (or find) the demo study + ledger accounts. Idempotent: a second call
 * returns the existing ids without creating duplicates.
 */
export async function seedDemo(db: SenuDatabase): Promise<SeedResult> {
  // --- ledger accounts (cost + payout) -----------------------------------
  const accountIds: Record<string, string> = {};
  for (const acct of LEDGER_ACCOUNT_SEEDS) {
    const inserted = await db
      .insert(ledgerAccounts)
      .values({ book: acct.book, name: acct.name })
      .onConflictDoNothing({
        target: [ledgerAccounts.book, ledgerAccounts.name],
      })
      .returning({ id: ledgerAccounts.id });

    let id = inserted[0]?.id;
    if (!id) {
      const [existing] = await db
        .select({ id: ledgerAccounts.id })
        .from(ledgerAccounts)
        .where(eq(ledgerAccounts.name, acct.name));
      if (!existing) throw new Error(`ledger account "${acct.name}" missing after seed`);
      id = existing.id;
    }
    accountIds[acct.book] = id;
  }

  // --- the one demo study (Split the Loot) -------------------------------
  const [existingStudy] = await db
    .select({ id: studies.id })
    .from(studies)
    .where(eq(studies.name, DEMO_STUDY_NAME));

  let studyId: string;
  let studyCreated = false;
  if (existingStudy) {
    studyId = existingStudy.id;
    // Idempotently ensure the demo study carries the effort-bonus (build #7) AND
    // the behavior export schema, even when it was seeded before these builds — a
    // no-op once set. Without the schema backfill a pre-existing demo study would
    // stay unbound and `kind=envelope` would 409 after the migration (codex P2).
    await db
      .update(studies)
      .set({
        bonusPaise: DEMO_BONUS_PAISE,
        behaviorSchemaId: "split_the_loot.v1",
      })
      .where(eq(studies.id, studyId));
  } else {
    const [row] = await db
      .insert(studies)
      .values({
        name: DEMO_STUDY_NAME,
        title: "Split the Loot",
        mode: "experiment",
        taskUrl: "https://decisionlab.click/split-the-loot",
        // Mode A arm-reporting contract (§7.3): the task declares `arm`; Senu
        // validates the returned value against {A, B} and tags the row.
        armField: "arm",
        armValues: ["A", "B"],
        minTimeS: 60,
        pricePaise: DEMO_PRICE_PAISE,
        bonusPaise: DEMO_BONUS_PAISE,
        // The demo task's behavior codebook — enables the senu.export.v1 envelope
        // export for this study out of the box.
        behaviorSchemaId: "split_the_loot.v1",
        hmacSecretRef: DEMO_HMAC_SECRET_REF,
      })
      .returning({ id: studies.id });
    if (!row) throw new Error("failed to insert demo study");
    studyId = row.id;
    studyCreated = true;
  }

  const costAccountId = accountIds.cost;
  const payoutAccountId = accountIds.payout;
  const cashAccountId = accountIds.cash;
  if (!costAccountId || !payoutAccountId || !cashAccountId) {
    throw new Error("ledger accounts missing after seed");
  }

  return { studyId, costAccountId, payoutAccountId, cashAccountId, studyCreated };
}

/** CLI entrypoint: `pnpm --filter @senu/db db:seed`. */
async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const db = createDb(url);
  const result = await seedDemo(db);
  // eslint-disable-next-line no-console
  console.log(
    `[seed] study ${result.studyId} (${result.studyCreated ? "created" : "exists"}) · ` +
      `cost ${result.costAccountId} · payout ${result.payoutAccountId} · ` +
      `cash ${result.cashAccountId}`,
  );
}

// Run only when invoked directly (not when imported by a test).
if (process.argv[1] && process.argv[1].endsWith("seed.ts")) {
  main().then(
    () => process.exit(0),
    (err) => {
      // eslint-disable-next-line no-console
      console.error("[seed] failed:", err);
      process.exit(1);
    },
  );
}
