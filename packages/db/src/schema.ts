import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const studyModeEnum = pgEnum("study_mode", [
  "data_collection",
  "experiment",
]);

export const attemptStatusEnum = pgEnum("attempt_status", [
  "issued",
  "completed",
  "rejected",
  "expired",
]);

export const ledgerBookEnum = pgEnum("ledger_book", ["cash", "payout", "cost"]);

export const ledgerDirectionEnum = pgEnum("ledger_direction", [
  "debit",
  "credit",
]);

export const payoutStateEnum = pgEnum("payout_state", [
  "created",
  "approved",
  "processing",
  "paid",
  "failed",
  "reversed",
]);

export const fraudKindEnum = pgEnum("fraud_kind", [
  "too_fast",
  "attention_fail",
  "device_dup",
  "phone_dup",
  "vpa_dup",
  "velocity",
]);

// ---------------------------------------------------------------------------
// Participants & consent (DPDP)
// ---------------------------------------------------------------------------

export const participants = pgTable("participants", {
  id: uuid("id").primaryKey().defaultRandom(),
  // PII is never stored raw — only salted hashes (ARCHITECTURE.md A7 / DESIGN §7.4).
  phoneHash: text("phone_hash").notNull().unique(),
  // P0-2: nullable-unique — two participants can never register the same VPA
  // (closes the "two participants same VPA both paid" race, #8). Postgres
  // treats NULLs as distinct, so participants without a VPA are unconstrained.
  upiVpaHash: text("upi_vpa_hash").unique(),
  college: text("college"),
  collegeType: text("college_type"),
  year: integer("year"),
  city: text("city"),
  lang: text("lang"),
  trustTier: text("trust_tier"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// WhatsApp OTP codes (ARCHITECTURE.md A2). The raw 6-digit code is NEVER stored —
// only its salted hash + expiry + an attempt counter. Keyed by phone_hash (the
// raw phone never lands here either). One active code per phone (PK on phone_hash).
export const otpCodes = pgTable("otp_codes", {
  phoneHash: text("phone_hash").primaryKey(),
  codeHash: text("code_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  attempts: integer("attempts").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// Per-phone request log for OTP rate-limiting (anti-pump). Append-only; a window
// query over created_at counts recent requests. Indexed for the window scan.
export const otpRequests = pgTable(
  "otp_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    phoneHash: text("phone_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("otp_requests_phone_created_idx").on(t.phoneHash, t.createdAt)],
);

export const consents = pgTable("consents", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id")
    .notNull()
    .references(() => participants.id),
  version: text("version").notNull(),
  dpdpAcceptedAt: timestamp("dpdp_accepted_at", { withTimezone: true }),
  ip: text("ip"),
  eighteenPlus: boolean("eighteen_plus").notNull().default(false),
});

// ---------------------------------------------------------------------------
// Studies & attempts
// ---------------------------------------------------------------------------

export const studies = pgTable("studies", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  // Participant-facing display title (the card/brief heading, DESIGN §6). `name`
  // is the internal/admin label; `title` is what the student reads. Defaults to
  // `name` at seed time when a study doesn't distinguish the two.
  title: text("title").notNull(),
  mode: studyModeEnum("mode").notNull(),
  taskUrl: text("task_url").notNull(),
  // Per-completion price in integer paise — the participant payout for finishing
  // this study (DESIGN §7.2). Phase 1 reads this onto the completion webhook's
  // `amountPaise` and the task-list reward chip; never a float (money.ts A3).
  pricePaise: bigint("price_paise", { mode: "bigint" }).notNull(),
  // For experiments: the declared arm field name in the completion payload and
  // the allowed set Senu validates against (DESIGN §7.3 / §8.1). Null for
  // data_collection studies.
  armField: text("arm_field"),
  armValues: text("arm_values").array(),
  minTimeS: integer("min_time_s").notNull().default(0),
  // Budget cap (build: study budget cap). The target audience size — the number
  // of verified completions Sidira is paying for. NULLABLE: null = uncapped (the
  // pre-cap behaviour). `startTask` reserves a slot at token issuance and refuses
  // (`study_full`) once `completed + live-issued ≥ target_completions`, so a
  // student is told "full" BEFORE doing any work, never after. Budget in INK is
  // derived = target_completions × price_paise (no separate column needed).
  targetCompletions: integer("target_completions"),
  // Reference (e.g. a secret-manager key id), never the secret itself.
  hmacSecretRef: text("hmac_secret_ref").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const attempts = pgTable(
  "attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    participantId: uuid("participant_id")
      .notNull()
      .references(() => participants.id),
    studyId: uuid("study_id")
      .notNull()
      .references(() => studies.id),
    token: text("token").notNull().unique(),
    arm: text("arm"),
    status: attemptStatusEnum("status").notNull().default("issued"),
    issuedAt: timestamp("issued_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("attempts_participant_study_idx").on(t.participantId, t.studyId),
  ],
);

export const completions = pgTable(
  "completions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    attemptId: uuid("attempt_id")
      .notNull()
      .unique()
      .references(() => attempts.id),
    // P0-2: identity columns denormalized from the attempt/participant so dedup
    // is enforced by the DB (race-safe), not a read-before-write guard.
    participantId: uuid("participant_id")
      .notNull()
      .references(() => participants.id),
    studyId: uuid("study_id")
      .notNull()
      .references(() => studies.id),
    // Nullable: the runner may not supply a fingerprint. Used by isDeviceSeen.
    deviceFingerprint: text("device_fingerprint"),
    // Denormalized completion token (the attempt's one-time token).
    token: text("token").notNull(),
    payloadChecksum: text("payload_checksum").notNull(),
    durationS: integer("duration_s").notNull(),
    attentionPass: boolean("attention_pass").notNull(),
    arm: text("arm"),
    rawPayload: jsonb("raw_payload").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // P0-2: one completion per participant per study, enforced at the DB so a
    // concurrent duplicate that beats verifyCompletion's read-before-write guard
    // is rejected with a unique violation (→ duplicate_completion, no payout).
    uniqueIndex("completions_participant_study_idx").on(
      t.participantId,
      t.studyId,
    ),
    // Supports the isDeviceSeen join (P1-4): device dups within a study.
    index("completions_device_study_idx").on(t.deviceFingerprint, t.studyId),
  ],
);

// ---------------------------------------------------------------------------
// Double-entry ledger (ARCHITECTURE.md A4) — journal is APPEND-ONLY.
// ---------------------------------------------------------------------------

export const ledgerAccounts = pgTable(
  "ledger_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    book: ledgerBookEnum("book").notNull(),
    name: text("name").notNull(),
  },
  (t) => [uniqueIndex("ledger_accounts_book_name_idx").on(t.book, t.name)],
);

export const ledgerTxns = pgTable("ledger_txns", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind").notNull(),
  ref: text("ref"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    txnId: uuid("txn_id")
      .notNull()
      .references(() => ledgerTxns.id),
    accountId: uuid("account_id")
      .notNull()
      .references(() => ledgerAccounts.id),
    direction: ledgerDirectionEnum("direction").notNull(),
    // Money is ALWAYS integer paise (never floats). bigint to hold large totals.
    amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
    currency: text("currency").notNull().default("INR"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("ledger_entries_txn_idx").on(t.txnId)],
);

// Derived + cached balances — reads use this, never SUM-the-journal (A4).
export const ledgerBalances = pgTable("ledger_balances", {
  accountId: uuid("account_id")
    .primaryKey()
    .references(() => ledgerAccounts.id),
  amountPaise: bigint("amount_paise", { mode: "bigint" })
    .notNull()
    .default(sql`0`),
});

// ---------------------------------------------------------------------------
// Payouts (RazorpayX async state machine, A3 #3)
// ---------------------------------------------------------------------------

export const payouts = pgTable(
  "payouts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    completionId: uuid("completion_id")
      .notNull()
      .references(() => completions.id),
    participantId: uuid("participant_id")
      .notNull()
      .references(() => participants.id),
    amountPaise: bigint("amount_paise", { mode: "bigint" }).notNull(),
    state: payoutStateEnum("state").notNull().default("created"),
    utr: text("utr"),
    // The RazorpayX provider-side payout id, set when the state machine advances
    // `created → processing` (build #4). Null until the provider has created the
    // payout; the reconciler polls `getPayout(providerRef)` to advance terminals.
    providerRef: text("provider_ref"),
    // A6: keyed by the completion token so a retry/replay never double-pays.
    idempotencyKey: text("idempotency_key").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  // The reconciler sweeps by state (`created` with no providerRef, `processing`
  // to poll), so index it for those scans (build #6 durable backbone).
  (t) => [index("payouts_state_idx").on(t.state)],
);

// ---------------------------------------------------------------------------
// Fraud flags (cash-grade baseline, #8)
// ---------------------------------------------------------------------------

export const fraudFlags = pgTable("fraud_flags", {
  id: uuid("id").primaryKey().defaultRandom(),
  attemptId: uuid("attempt_id")
    .notNull()
    .references(() => attempts.id),
  kind: fraudKindEnum("kind").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ---------------------------------------------------------------------------
// Inferred row types
// ---------------------------------------------------------------------------

export type Participant = typeof participants.$inferSelect;
export type NewParticipant = typeof participants.$inferInsert;
export type Consent = typeof consents.$inferSelect;
export type OtpCode = typeof otpCodes.$inferSelect;
export type NewOtpCode = typeof otpCodes.$inferInsert;
export type OtpRequest = typeof otpRequests.$inferSelect;
export type Study = typeof studies.$inferSelect;
export type Attempt = typeof attempts.$inferSelect;
export type NewAttempt = typeof attempts.$inferInsert;
export type Completion = typeof completions.$inferSelect;
export type NewCompletion = typeof completions.$inferInsert;
export type LedgerAccount = typeof ledgerAccounts.$inferSelect;
export type LedgerTxn = typeof ledgerTxns.$inferSelect;
export type LedgerEntry = typeof ledgerEntries.$inferSelect;
export type LedgerBalance = typeof ledgerBalances.$inferSelect;
export type Payout = typeof payouts.$inferSelect;
export type NewPayout = typeof payouts.$inferInsert;
export type FraudFlag = typeof fraudFlags.$inferSelect;
