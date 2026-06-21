import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  attemptStatusEnum,
  bonusReviewActionEnum,
  bonusReviews,
  completions,
  fraudKindEnum,
  ledgerBookEnum,
  ledgerDirectionEnum,
  otpCodes,
  participants,
  payoutLegEnum,
  payoutStateEnum,
  payouts,
  studies,
  studyModeEnum,
} from "../src/schema.js";
import { DEMO_BONUS_PAISE, LEDGER_ACCOUNT_SEEDS } from "../src/seed.js";

const here = dirname(fileURLToPath(import.meta.url));
const migrationDir = join(here, "..", "migrations");

// Schema smoke test (no DB): asserts the enum value sets the rest of the system
// depends on. The repo layer itself is integration-bound (real Postgres) and is
// exercised end-to-end via the @senu/core fakes + the console webhook test.
describe("db schema enums", () => {
  it("ledger books are exactly cash/payout/cost", () => {
    expect(ledgerBookEnum.enumValues).toEqual(["cash", "payout", "cost"]);
  });

  it("ledger directions are debit/credit", () => {
    expect(ledgerDirectionEnum.enumValues).toEqual(["debit", "credit"]);
  });

  it("payout states cover the full async state machine (incl. held bonus, build #7)", () => {
    expect(payoutStateEnum.enumValues).toEqual([
      "created",
      "held",
      "approved",
      "processing",
      "paid",
      "failed",
      "reversed",
    ]);
  });

  it("attempt statuses", () => {
    expect(attemptStatusEnum.enumValues).toEqual([
      "issued",
      "completed",
      "rejected",
      "expired",
    ]);
  });

  it("study modes", () => {
    expect(studyModeEnum.enumValues).toEqual([
      "data_collection",
      "experiment",
    ]);
  });

  it("fraud kinds include vpa_dup and velocity", () => {
    expect(fraudKindEnum.enumValues).toEqual([
      "too_fast",
      "attention_fail",
      "device_dup",
      "phone_dup",
      "vpa_dup",
      "velocity",
    ]);
  });
});

// P0-2: race-safe dedup is enforced by DB constraints, not read-before-write.
describe("db schema dedup constraints (P0-2)", () => {
  const cols = getTableColumns(completions);
  const pCols = getTableColumns(participants);

  it("completions carries denormalized dedup columns", () => {
    // participant_id / study_id / token are NOT NULL; device_fingerprint is
    // nullable (the runner may not supply one).
    expect(cols.participantId.notNull).toBe(true);
    expect(cols.studyId.notNull).toBe(true);
    expect(cols.token.notNull).toBe(true);
    expect(cols.deviceFingerprint.notNull).toBe(false);
    expect(cols.deviceFingerprint.name).toBe("device_fingerprint");
  });

  it("participants.upi_vpa_hash is nullable-unique (phone_hash stays unique)", () => {
    expect(pCols.upiVpaHash.isUnique).toBe(true);
    expect(pCols.upiVpaHash.notNull).toBe(false);
    expect(pCols.phoneHash.isUnique).toBe(true);
    expect(pCols.phoneHash.notNull).toBe(true);
  });

  it("otp_codes stores only a hashed code (no raw-code column), keyed by phone_hash", () => {
    const oc = getTableColumns(otpCodes);
    // PK on phone_hash; a salted code HASH, never the raw code; expiry + attempts.
    expect(oc.phoneHash.primary).toBe(true);
    expect(oc.codeHash.name).toBe("code_hash");
    expect(oc.codeHash.notNull).toBe(true);
    expect(oc.expiresAt.notNull).toBe(true);
    expect(oc.attempts.notNull).toBe(true);
    // There is no plaintext "code" column — only the hash.
    expect(Object.keys(oc)).not.toContain("code");
  });

  // The dedup constraints were introduced by an earlier migration; later
  // migrations (e.g. otp tables) append on top, so scan ALL migration SQL for the
  // constraint text rather than assuming it lives in the most recent file.
  it("the migrations add the unique(participant,study) + vpa constraints", () => {
    const journal = JSON.parse(
      readFileSync(join(migrationDir, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const allSql = journal.entries
      .map((e) => readFileSync(join(migrationDir, `${e.tag}.sql`), "utf8"))
      .join("\n");
    expect(allSql).toContain(
      'CREATE UNIQUE INDEX "completions_participant_study_idx"',
    );
    expect(allSql).toContain('"participant_id","study_id"');
    expect(allSql).toContain('ADD COLUMN "device_fingerprint" text');
    expect(allSql).toContain(
      'ADD CONSTRAINT "participants_upi_vpa_hash_unique" UNIQUE("upi_vpa_hash")',
    );
  });

  it("the otp tables migration creates otp_codes + otp_requests", () => {
    const journal = JSON.parse(
      readFileSync(join(migrationDir, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const allSql = journal.entries
      .map((e) => readFileSync(join(migrationDir, `${e.tag}.sql`), "utf8"))
      .join("\n");
    expect(allSql).toContain('CREATE TABLE "otp_codes"');
    expect(allSql).toContain('"code_hash" text NOT NULL');
    expect(allSql).toContain('CREATE TABLE "otp_requests"');
  });

  it("a migration adds studies.target_completions as a nullable integer (budget cap)", () => {
    const sc = getTableColumns(studies);
    expect(sc.targetCompletions.name).toBe("target_completions");
    // Nullable: null = uncapped (safe on a non-empty studies table).
    expect(sc.targetCompletions.notNull).toBe(false);

    const journal = JSON.parse(
      readFileSync(join(migrationDir, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const allSql = journal.entries
      .map((e) => readFileSync(join(migrationDir, `${e.tag}.sql`), "utf8"))
      .join("\n");
    expect(allSql).toContain(
      'ALTER TABLE "studies" ADD COLUMN "target_completions" integer',
    );
    // No NOT NULL / default → a clean nullable add (no backfill required).
    expect(allSql).not.toContain('"target_completions" integer NOT NULL');
  });
});

// Build #4: payout state machine — provider_ref column + the cash/bank-out seed.
describe("db schema payouts (state machine, build #4)", () => {
  const cols = getTableColumns(payouts);

  it("payouts carries a nullable provider_ref for the RazorpayX payout id", () => {
    expect(cols.providerRef.name).toBe("provider_ref");
    expect(cols.providerRef.notNull).toBe(false);
  });

  it("idempotency_key stays unique (A6: token-keyed, never double-pay)", () => {
    expect(cols.idempotencyKey.isUnique).toBe(true);
    expect(cols.idempotencyKey.notNull).toBe(true);
  });

  it("the seed introduces the cash/bank-out ledger account for settlement", () => {
    const cash = LEDGER_ACCOUNT_SEEDS.find((a) => a.book === "cash");
    expect(cash).toBeDefined();
    expect(cash!.name).toBe("RazorpayX cash / bank-out");
    // All three Phase-1 books are seeded: cost, payout, cash.
    expect(LEDGER_ACCOUNT_SEEDS.map((a) => a.book).sort()).toEqual([
      "cash",
      "cost",
      "payout",
    ]);
  });

  it("a migration adds the payouts provider_ref column + state index", () => {
    const journal = JSON.parse(
      readFileSync(join(migrationDir, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const allSql = journal.entries
      .map((e) => readFileSync(join(migrationDir, `${e.tag}.sql`), "utf8"))
      .join("\n");
    expect(allSql).toContain('ALTER TABLE "payouts" ADD COLUMN "provider_ref" text');
    expect(allSql).toContain('CREATE INDEX "payouts_state_idx"');
  });
});

// Build #3: studies carries the participant-facing title + per-completion price.
describe("db schema studies (task-play loop)", () => {
  const cols = getTableColumns(studies);

  it("studies has a title + price_paise the task list + payout read", () => {
    expect(cols.title.name).toBe("title");
    expect(cols.title.notNull).toBe(true);
    expect(cols.pricePaise.name).toBe("price_paise");
    expect(cols.pricePaise.notNull).toBe(true);
    // already-present task-play columns the runner/verify rely on.
    expect(cols.taskUrl.name).toBe("task_url");
    expect(cols.minTimeS.name).toBe("min_time_s");
    expect(cols.hmacSecretRef.name).toBe("hmac_secret_ref");
  });

  it("a migration adds the studies title + price_paise columns", () => {
    const journal = JSON.parse(
      readFileSync(join(migrationDir, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const allSql = journal.entries
      .map((e) => readFileSync(join(migrationDir, `${e.tag}.sql`), "utf8"))
      .join("\n");
    expect(allSql).toContain('ALTER TABLE "studies" ADD COLUMN "title" text NOT NULL');
    expect(allSql).toContain(
      'ALTER TABLE "studies" ADD COLUMN "price_paise" bigint NOT NULL',
    );
  });
});

// Build #7: effort-bonus split (base + bonus), a held payout state, the payout
// leg, and the bonus-review audit table.
describe("db schema effort-bonus (build #7)", () => {
  const studyCols = getTableColumns(studies);
  const payoutCols = getTableColumns(payouts);
  const reviewCols = getTableColumns(bonusReviews);

  it("studies has bonus_paise alongside the existing price_paise (base)", () => {
    expect(studyCols.bonusPaise.name).toBe("bonus_paise");
    expect(studyCols.bonusPaise.notNull).toBe(true);
    // price_paise keeps its meaning — the BASE leg.
    expect(studyCols.pricePaise.name).toBe("price_paise");
  });

  it("payouts carries a leg (base/bonus), defaulting base", () => {
    expect(payoutCols.leg.name).toBe("leg");
    expect(payoutCols.leg.notNull).toBe(true);
    expect(payoutLegEnum.enumValues).toEqual(["base", "bonus"]);
  });

  it("the held state sits between created and approved (no premature settle)", () => {
    const states = payoutStateEnum.enumValues;
    expect(states).toContain("held");
    expect(states.indexOf("held")).toBe(states.indexOf("created") + 1);
  });

  it("bonus_reviews is an immutable operator audit (approve_bonus / reflag)", () => {
    expect(bonusReviewActionEnum.enumValues).toEqual([
      "approve_bonus",
      "reflag",
    ]);
    expect(reviewCols.completionId.notNull).toBe(true);
    expect(reviewCols.action.notNull).toBe(true);
    expect(reviewCols.operator.notNull).toBe(true);
  });

  it("the demo study seeds a positive effort-bonus so the leg is exercised", () => {
    expect(DEMO_BONUS_PAISE).toBeGreaterThan(0n);
  });

  it("the migration adds bonus_paise (default 0), the payout leg, and the unique (completion, leg)", () => {
    const journal = JSON.parse(
      readFileSync(join(migrationDir, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const allSql = journal.entries
      .map((e) => readFileSync(join(migrationDir, `${e.tag}.sql`), "utf8"))
      .join("\n");
    // Safe on a non-empty studies table: a default-0 nullable-free add (no backfill).
    expect(allSql).toContain(
      'ALTER TABLE "studies" ADD COLUMN "bonus_paise" bigint DEFAULT 0 NOT NULL',
    );
    expect(allSql).toContain(
      'ALTER TABLE "payouts" ADD COLUMN "leg" "payout_leg" DEFAULT \'base\' NOT NULL',
    );
    expect(allSql).toContain(
      "ADD VALUE 'held'",
    );
    expect(allSql).toContain(
      'CREATE UNIQUE INDEX "payouts_completion_leg_idx"',
    );
    expect(allSql).toContain('CREATE TABLE "bonus_reviews"');
  });
});
