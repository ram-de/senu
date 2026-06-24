import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  APP_SETTINGS_ID,
  admissionStatusEnum,
  appSettings,
  attempts,
  attemptStatusEnum,
  bonusReviewActionEnum,
  bonusReviews,
  completions,
  consents,
  fraudKindEnum,
  ledgerBookEnum,
  ledgerDirectionEnum,
  notificationStateEnum,
  notifications,
  otpCodes,
  participantQualityProfiles,
  participants,
  payoutLegEnum,
  payoutStateEnum,
  payouts,
  qualityDimensionEnum,
  qualityObservations,
  studies,
  studyModeEnum,
  studySpecs,
  studyTargetingSpecs,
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

  it("#121: studies + completions gain allow_repeat_participants (bool NOT NULL DEFAULT false)", () => {
    const sc = getTableColumns(studies);
    const cc = getTableColumns(completions);
    // The study-level flag (default off ⇒ existing studies non-repeatable).
    expect(sc.allowRepeatParticipants.name).toBe("allow_repeat_participants");
    expect(sc.allowRepeatParticipants.notNull).toBe(true);
    expect(sc.allowRepeatParticipants.hasDefault).toBe(true);
    // The DENORMALIZED flag on completions (the partial unique index reads it).
    expect(cc.allowRepeatParticipants.name).toBe("allow_repeat_participants");
    expect(cc.allowRepeatParticipants.notNull).toBe(true);
    expect(cc.allowRepeatParticipants.hasDefault).toBe(true);
  });

  it("#121: the migration is additive (default false) and makes the completions unique index PARTIAL", () => {
    const journal = JSON.parse(
      readFileSync(join(migrationDir, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const allSql = journal.entries
      .map((e) => readFileSync(join(migrationDir, `${e.tag}.sql`), "utf8"))
      .join("\n");
    // Additive, default-safe column adds on BOTH tables (no backfill needed).
    expect(allSql).toContain(
      'ALTER TABLE "studies" ADD COLUMN "allow_repeat_participants" boolean DEFAULT false NOT NULL',
    );
    expect(allSql).toContain(
      'ALTER TABLE "completions" ADD COLUMN "allow_repeat_participants" boolean DEFAULT false NOT NULL',
    );
    // The one-completion-per-participant unique index is recreated PARTIAL on
    // allow_repeat_participants = false — so it still covers every existing
    // (default-off) row, but excludes a repeat-enabled study's rows.
    expect(allSql).toContain('DROP INDEX "completions_participant_study_idx"');
    expect(allSql).toMatch(
      /CREATE UNIQUE INDEX "completions_participant_study_idx"[\s\S]*WHERE "completions"\."allow_repeat_participants" = false/,
    );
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

// Build #8: opt-in WhatsApp alerts — the encrypted contactable phone, the alert
// consent audit columns, and the durable notification outbox table.
describe("db schema WhatsApp alerts (build #8)", () => {
  const pCols = getTableColumns(participants);
  const cCols = getTableColumns(consents);
  const nCols = getTableColumns(notifications);

  it("notification states are exactly pending/sending/sent/failed/cancelled", () => {
    expect(notificationStateEnum.enumValues).toEqual([
      "pending",
      "sending",
      "sent",
      "failed",
      "cancelled",
    ]);
  });

  it("participants.alert_phone_e164_enc is a NULLABLE text (opt-in only; A7 default unchanged)", () => {
    expect(pCols.alertPhoneE164Enc.name).toBe("alert_phone_e164_enc");
    expect(pCols.alertPhoneE164Enc.notNull).toBe(false);
    // phone_hash stays the A7 default for everyone.
    expect(pCols.phoneHash.notNull).toBe(true);
  });

  it("consents carries the alert-consent audit columns (all nullable)", () => {
    expect(cCols.whatsappAlertsAcceptedAt.name).toBe(
      "whatsapp_alerts_accepted_at",
    );
    expect(cCols.whatsappAlertsAcceptedAt.notNull).toBe(false);
    expect(cCols.whatsappAlertsConsentVersion.name).toBe(
      "whatsapp_alerts_consent_version",
    );
    expect(cCols.whatsappAlertsConsentVersion.notNull).toBe(false);
    expect(cCols.whatsappAlertsWithdrawnAt.name).toBe(
      "whatsapp_alerts_withdrawn_at",
    );
    expect(cCols.whatsappAlertsWithdrawnAt.notNull).toBe(false);
  });

  it("notifications is a durable outbox (state default pending, attempts default 0)", () => {
    expect(nCols.participantId.notNull).toBe(true);
    expect(nCols.studyId.notNull).toBe(true);
    expect(nCols.channel.notNull).toBe(true);
    expect(nCols.template.notNull).toBe(true);
    expect(nCols.state.notNull).toBe(true);
    expect(nCols.attempts.notNull).toBe(true);
    expect(nCols.lastError.notNull).toBe(false);
    expect(nCols.sentAt.notNull).toBe(false);
    // P0 claim lease: null while pending, stamped on claim.
    expect(nCols.claimedAt.name).toBe("claimed_at");
    expect(nCols.claimedAt.notNull).toBe(false);
    // P0 fix-2: per-claim token gating every terminal mark.
    expect(nCols.claimToken.name).toBe("claim_token");
    expect(nCols.claimToken.notNull).toBe(false);
  });

  it("consents has a UNIQUE index on participant_id (P2 — deterministic recheck)", () => {
    const journal = JSON.parse(
      readFileSync(join(migrationDir, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const allSql = journal.entries
      .map((e) => readFileSync(join(migrationDir, `${e.tag}.sql`), "utf8"))
      .join("\n");
    expect(allSql).toContain(
      'CREATE UNIQUE INDEX "consents_participant_id_idx"',
    );
  });

  it("the migration adds the columns + the outbox table with the dedup + state indexes", () => {
    const journal = JSON.parse(
      readFileSync(join(migrationDir, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const allSql = journal.entries
      .map((e) => readFileSync(join(migrationDir, `${e.tag}.sql`), "utf8"))
      .join("\n");
    // Additive, nullable column adds (safe on non-empty tables — no NOT NULL).
    expect(allSql).toContain(
      'ALTER TABLE "participants" ADD COLUMN "alert_phone_e164_enc" text',
    );
    expect(allSql).not.toContain('"alert_phone_e164_enc" text NOT NULL');
    expect(allSql).toContain(
      'ALTER TABLE "consents" ADD COLUMN "whatsapp_alerts_accepted_at"',
    );
    expect(allSql).toContain(
      'ALTER TABLE "consents" ADD COLUMN "whatsapp_alerts_withdrawn_at"',
    );
    expect(allSql).toContain('CREATE TABLE "notifications"');
    expect(allSql).toContain(
      'CREATE UNIQUE INDEX "notifications_participant_study_channel_idx"',
    );
    expect(allSql).toContain('CREATE INDEX "notifications_state_idx"');
    // claimed_at + claim_token are part of the fresh CREATE TABLE (outbox is new).
    expect(allSql).toContain('"claimed_at" timestamp with time zone');
    expect(allSql).toContain('"claim_token" text');
    expect(allSql).toContain(
      `CREATE TYPE "public"."notification_state" AS ENUM('pending', 'sending', 'sent', 'failed', 'cancelled')`,
    );
  });
});

// Issue #42: participant waitlist + admission cap. Additive enum + columns +
// app_settings table; existing participants backfill to admitted.
describe("db schema participant waitlist (issue #42)", () => {
  const pCols = getTableColumns(participants);
  const sCols = getTableColumns(appSettings);

  it("admission_status enum is exactly admitted/waitlisted", () => {
    expect(admissionStatusEnum.enumValues).toEqual(["admitted", "waitlisted"]);
  });

  it("participants gains admission_status (NOT NULL, default admitted) + admitted_at", () => {
    expect(pCols.admissionStatus.name).toBe("admission_status");
    expect(pCols.admissionStatus.notNull).toBe(true);
    // admittedAt is nullable (null only while waitlisted).
    expect(pCols.admittedAt.name).toBe("admitted_at");
    expect(pCols.admittedAt.notNull).toBe(false);
  });

  it("app_settings is a single-row, typed config table (cap + auto-admit)", () => {
    expect(sCols.id.primary).toBe(true);
    expect(sCols.participantCap.name).toBe("participant_cap");
    expect(sCols.participantCap.notNull).toBe(true);
    expect(sCols.autoAdmitEnabled.name).toBe("auto_admit_enabled");
    expect(sCols.autoAdmitEnabled.notNull).toBe(true);
    expect(APP_SETTINGS_ID).toBe("singleton");
  });

  it("the migration is additive: status defaults admitted, admitted_at backfills, app_settings is new", () => {
    const journal = JSON.parse(
      readFileSync(join(migrationDir, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const allSql = journal.entries
      .map((e) => readFileSync(join(migrationDir, `${e.tag}.sql`), "utf8"))
      .join("\n");
    expect(allSql).toContain(
      `CREATE TYPE "public"."admission_status" AS ENUM('admitted', 'waitlisted')`,
    );
    // Default 'admitted' makes the NOT NULL add safe on existing rows.
    expect(allSql).toContain(
      `ADD COLUMN "admission_status" "admission_status" DEFAULT 'admitted' NOT NULL`,
    );
    // admitted_at is a clean nullable add + an explicit backfill to created_at.
    expect(allSql).toContain(
      'ADD COLUMN "admitted_at" timestamp with time zone',
    );
    expect(allSql).not.toContain('"admitted_at" timestamp with time zone NOT NULL');
    expect(allSql).toContain(
      'UPDATE "participants" SET "admitted_at" = "created_at"',
    );
    expect(allSql).toContain('CREATE TABLE "app_settings"');
    expect(allSql).toContain('"participant_cap" integer DEFAULT 200 NOT NULL');
    expect(allSql).toContain(
      '"auto_admit_enabled" boolean DEFAULT false NOT NULL',
    );
  });
});

// Issue #43 (epic #48): respondent quality scoring SCHEMA-ONLY foundation. A new
// quality_dimension enum + three NEW tables (profiles, append-only observations,
// versioned targeting specs). Purely additive — no existing table is altered.
describe("db schema respondent quality (issue #43, epic #48)", () => {
  const profileCols = getTableColumns(participantQualityProfiles);
  const obsCols = getTableColumns(qualityObservations);
  const specCols = getTableColumns(studyTargetingSpecs);

  it("quality_dimension enum has the 10 axes, language split Tamil/English, no demographics", () => {
    expect(qualityDimensionEnum.enumValues).toEqual([
      "identity_confidence",
      "protocol_adherence",
      "attentive_deliberateness",
      "language_comfort_ta",
      "language_comfort_en",
      "expressive_richness",
      "local_context_salience",
      "reliability",
      "device_session_stability",
      "experimental_neutrality",
    ]);
    // Demographics are quota/context, never quality dimensions.
    expect(qualityDimensionEnum.enumValues).not.toContain("college_type");
    expect(qualityDimensionEnum.enumValues).not.toContain("city");
  });

  it("participant_quality_profiles carries the Beta-Binomial fields with unobserved-prior defaults", () => {
    expect(profileCols.participantId.notNull).toBe(true);
    expect(profileCols.dimension.notNull).toBe(true);
    // Posterior point state — NOT NULL with the flat Beta(1,1) prior defaults.
    expect(profileCols.mean.notNull).toBe(true);
    expect(profileCols.confidence.notNull).toBe(true);
    expect(profileCols.alpha.notNull).toBe(true);
    expect(profileCols.beta.notNull).toBe(true);
    // Trait/state split + last-observed are nullable (until distinguished).
    expect(profileCols.traitMean.notNull).toBe(false);
    expect(profileCols.recentMean.notNull).toBe(false);
    expect(profileCols.lastObservedAt.notNull).toBe(false);
    expect(profileCols.sourceMix.name).toBe("source_mix");
  });

  it("quality_observations is an append-only log; signal_kind is plain text (not an enum)", () => {
    expect(obsCols.participantId.notNull).toBe(true);
    // study/attempt/completion are all nullable (onboarding seeds have none).
    expect(obsCols.studyId.notNull).toBe(false);
    expect(obsCols.attemptId.notNull).toBe(false);
    expect(obsCols.completionId.notNull).toBe(false);
    expect(obsCols.dimension.notNull).toBe(true);
    expect(obsCols.signalKind.name).toBe("signal_kind");
    expect(obsCols.signalKind.notNull).toBe(true);
    // signal_kind is a free-form text column — the kind set grows in #44/#46.
    expect(obsCols.signalKind.enumValues).toBeUndefined();
    expect(obsCols.value.notNull).toBe(true);
    expect(obsCols.weight.notNull).toBe(true);
  });

  it("study_targeting_specs is versioned, jsonb spec bodies + exploration rate", () => {
    expect(specCols.studyId.notNull).toBe(true);
    expect(specCols.specVersion.name).toBe("spec_version");
    expect(specCols.specVersion.notNull).toBe(true);
    expect(specCols.quality_weights.name).toBe("quality_weights");
    expect(specCols.minimums.name).toBe("minimums");
    expect(specCols.quotas.name).toBe("quotas");
    expect(specCols.explorationRate.name).toBe("exploration_rate");
  });

  it("the migration is additive: a new enum + three new tables + their indexes, no ALTER of existing tables", () => {
    const journal = JSON.parse(
      readFileSync(join(migrationDir, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const qualityTag = journal.entries.find((e) =>
      e.tag.endsWith("respondent_quality_schema"),
    );
    expect(qualityTag).toBeDefined();
    const sql = readFileSync(
      join(migrationDir, `${qualityTag!.tag}.sql`),
      "utf8",
    );
    expect(sql).toContain('CREATE TYPE "public"."quality_dimension" AS ENUM');
    expect(sql).toContain('CREATE TABLE "participant_quality_profiles"');
    expect(sql).toContain('CREATE TABLE "quality_observations"');
    expect(sql).toContain('CREATE TABLE "study_targeting_specs"');
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "participant_quality_profiles_participant_dimension_idx"',
    );
    expect(sql).toContain(
      'CREATE INDEX "quality_observations_observed_at_idx"',
    );
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "study_targeting_specs_study_version_idx"',
    );
    // The unobserved-prior defaults are encoded in the DDL.
    expect(sql).toContain('"alpha" double precision DEFAULT 1 NOT NULL');
    expect(sql).toContain('"beta" double precision DEFAULT 1 NOT NULL');
    // STRICTLY ADDITIVE: the only ALTER TABLEs add FK constraints to the THREE
    // NEW tables — no existing table (participants/studies/...) is altered, and
    // nothing is dropped. (drizzle emits FKs as ALTER ... ADD CONSTRAINT.)
    const alteredTables = [...sql.matchAll(/ALTER TABLE "([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect([...new Set(alteredTables)].sort()).toEqual([
      "participant_quality_profiles",
      "quality_observations",
      "study_targeting_specs",
    ]);
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.includes("ALTER TABLE")) {
        // Every ALTER is an additive ADD CONSTRAINT (FK), never a column/type change.
        expect(stmt).toContain("ADD CONSTRAINT");
      }
    }
    expect(sql).not.toContain("DROP ");
  });
});

// Issue #46 (epic #48): DPDP right-to-erasure (cascade the two participant FKs) +
// idempotency (partial unique on (completion_id, dimension) WHERE completion_id IS
// NOT NULL). Migration 0012; resolves the #43-deferred erasure decision.
describe("db schema quality erasure + idempotency (issue #46, epic #48)", () => {
  function migration0012(): string {
    const journal = JSON.parse(
      readFileSync(join(migrationDir, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const tag = journal.entries.find((e) =>
      e.tag.endsWith("quality_erasure_and_idempotency"),
    );
    expect(tag).toBeDefined();
    return readFileSync(join(migrationDir, `${tag!.tag}.sql`), "utf8");
  }

  it("the journal tag matches the renamed migration file (resolvable by tag)", () => {
    // migration0012() throws if the tag/file are out of sync (schema.test resolves
    // migrations by journal tag — a mismatch must fail loudly here, not silently).
    expect(migration0012()).toContain("ALTER TABLE");
  });

  it("re-points BOTH participant FKs to ON DELETE cascade (DPDP erasure)", () => {
    const sql = migration0012();
    // Each FK is dropped then re-added with cascade — derived personal data is
    // erased when the participant is erased.
    expect(sql).toContain(
      'ALTER TABLE "participant_quality_profiles" DROP CONSTRAINT "participant_quality_profiles_participant_id_participants_id_fk"',
    );
    expect(sql).toContain(
      'ALTER TABLE "quality_observations" DROP CONSTRAINT "quality_observations_participant_id_participants_id_fk"',
    );
    expect(sql).toContain(
      'ALTER TABLE "participant_quality_profiles" ADD CONSTRAINT "participant_quality_profiles_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE cascade',
    );
    expect(sql).toContain(
      'ALTER TABLE "quality_observations" ADD CONSTRAINT "quality_observations_participant_id_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."participants"("id") ON DELETE cascade',
    );
  });

  it("the study_id FK is NOT touched (studies aren't erased per-participant)", () => {
    const sql = migration0012();
    expect(sql).not.toContain(
      "quality_observations_study_id_studies_id_fk",
    );
  });

  it("adds the partial unique (completion_id, dimension) idempotency index", () => {
    const sql = migration0012();
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "quality_observations_completion_dimension_idx" ON "quality_observations" USING btree ("completion_id","dimension") WHERE "quality_observations"."completion_id" IS NOT NULL',
    );
  });

  it("alters ONLY the two quality tables — no other table is touched", () => {
    const sql = migration0012();
    const alteredTables = [...sql.matchAll(/ALTER TABLE "([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect([...new Set(alteredTables)].sort()).toEqual([
      "participant_quality_profiles",
      "quality_observations",
    ]);
  });
});

// Study Studio (epic #87, build 5/5): the persisted StudySpec table, the
// studies→spec pointer, and the durable play-start column — migration 0015.
describe("db schema Study Studio (build 5/5, migration 0015)", () => {
  const specCols = getTableColumns(studySpecs);
  const studyCols = getTableColumns(studies);
  const attemptCols = getTableColumns(attempts);

  it("study_specs carries id/study_id/template_id/version/config(jsonb)/created_at", () => {
    expect(specCols.id.name).toBe("id");
    expect(specCols.studyId.name).toBe("study_id");
    expect(specCols.studyId.notNull).toBe(true);
    expect(specCols.templateId.name).toBe("template_id");
    expect(specCols.templateId.notNull).toBe(true);
    expect(specCols.version.name).toBe("version");
    expect(specCols.version.notNull).toBe(true);
    expect(specCols.config.name).toBe("config");
    expect(specCols.config.notNull).toBe(true);
    expect(specCols.config.dataType).toBe("json"); // jsonb
    expect(specCols.createdAt.name).toBe("created_at");
  });

  it("studies gains study_template_id + current_spec_id (both nullable — legacy-safe)", () => {
    expect(studyCols.studyTemplateId.name).toBe("study_template_id");
    expect(studyCols.studyTemplateId.notNull).toBe(false);
    expect(studyCols.currentSpecId.name).toBe("current_spec_id");
    expect(studyCols.currentSpecId.notNull).toBe(false);
  });

  it("attempts gains a nullable play_started_at (durable server play-start, #90)", () => {
    expect(attemptCols.playStartedAt.name).toBe("play_started_at");
    expect(attemptCols.playStartedAt.notNull).toBe(false);
  });

  it("migration 0015 creates study_specs, the two FKs, the columns, and is additive", () => {
    const sql = readFileSync(
      join(migrationDir, "0015_abandoned_nico_minoru.sql"),
      "utf8",
    );
    expect(sql).toContain('CREATE TABLE "study_specs"');
    expect(sql).toContain(
      'ALTER TABLE "attempts" ADD COLUMN "play_started_at" timestamp with time zone',
    );
    expect(sql).toContain(
      'ALTER TABLE "studies" ADD COLUMN "study_template_id" text',
    );
    expect(sql).toContain(
      'ALTER TABLE "studies" ADD COLUMN "current_spec_id" uuid',
    );
    // The circular FK pair: study_specs.study_id → studies, studies.current_spec_id → study_specs.
    expect(sql).toContain(
      'ADD CONSTRAINT "study_specs_study_id_studies_id_fk"',
    );
    expect(sql).toContain(
      'ADD CONSTRAINT "studies_current_spec_id_study_specs_id_fk"',
    );
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "study_specs_study_version_idx"',
    );
    // ADDITIVE only — no DROP / no NOT NULL backfill on an existing table.
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN)/i);
  });
});
