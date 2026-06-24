import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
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
  // `held` (build #7) — the withheld effort-bonus leg: the bonus is OWED-IF-
  // APPROVED but its cost/liability is NOT yet recognized and NO provider call
  // has been made. A held payout posts NO ledger entry (it may never be owed);
  // only an operator `Approve bonus` releases it `held → created`, recognizing
  // the bonus cost+liability at THAT point and enqueuing it like any payout.
  "created",
  "held",
  "approved",
  "processing",
  "paid",
  "failed",
  "reversed",
]);

// A payout's leg (build #7). Every completion's BASE payout auto-releases on a
// clean verify (as today); the EFFORT-BONUS payout is a distinct, separately-
// gated leg (DESIGN §7.1 ₹30 base + up to ₹20 bonus). `leg` distinguishes the
// two payout rows that can exist for one completion. Default `base` is safe on
// the existing single-payout rows.
export const payoutLegEnum = pgEnum("payout_leg", ["base", "bonus"]);

// The notification outbox state (build #8 — opt-in WhatsApp "new study" alerts).
// `pending` → drained → `sent` | `failed`; `cancelled` when the participant opted
// out (or became ineligible) before the row was sent. Indexed for the drain scan.
export const notificationStateEnum = pgEnum("notification_state", [
  "pending",
  // `sending` (build #8 P0 fix) — a row CLAIMED by a drain via FOR UPDATE SKIP
  // LOCKED + stamped `claimed_at`. The claim is atomic (pending→sending), so two
  // concurrent drains never send the same row, and a terminal mark is conditional
  // on `sending` so it can't resurrect a `cancelled` row. A `sending` row whose
  // `claimed_at` is older than the lease is reclaimable (a crashed drain).
  "sending",
  "sent",
  "failed",
  "cancelled",
]);

export const fraudKindEnum = pgEnum("fraud_kind", [
  "too_fast",
  "attention_fail",
  "device_dup",
  "phone_dup",
  "vpa_dup",
  "velocity",
]);

// Participant ADMISSION status (issue #42 — participant waitlist + admission cap).
// `admitted` — past the capacity gate; collects UPI and onboards fully.
// `waitlisted` — signed up over the cap (concierge mode); deferred at the UPI
// step until an operator (or the auto-admit drain) promotes them. The two-value
// enum keeps the column tight; existing rows backfill to `admitted` (they were
// all let in before the cap existed). This governs ONBOARDING ADMISSION ONLY —
// it never touches payment (verifyCompletion stays the sole payment authority).
export const admissionStatusEnum = pgEnum("admission_status", [
  "admitted",
  "waitlisted",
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
  // Build #8: the AES-256-GCM-encrypted CONTACTABLE E.164, populated ONLY for
  // participants who opted into WhatsApp "new study" alerts. NULL by default — A7
  // is unchanged: everyone keeps `phoneHash` (one-way) and the raw number is never
  // persisted; this reversible column exists only because an alert needs a number
  // it can actually message. Cleared to NULL on opt-out. Bound by AAD to the row.
  alertPhoneE164Enc: text("alert_phone_e164_enc"),
  // Issue #42: the admission decision made at signup (after demographics, before
  // UPI). NOT NULL DEFAULT 'admitted' is safe on the existing non-empty table —
  // every pre-cap participant was admitted. A new over-cap signup is written
  // `waitlisted` atomically (see admitParticipant); a waitlisted participant has
  // NO upi_vpa_hash yet (UPI is deferred until they're admitted).
  admissionStatus: admissionStatusEnum("admission_status")
    .notNull()
    .default("admitted"),
  // Issue #42: when the participant crossed the gate into `admitted`. For a
  // directly-admitted signup this equals createdAt; for a promoted-from-waitlist
  // one it's the promotion time. NULL only while `waitlisted`. The migration
  // backfills existing rows to createdAt (they were admitted at signup).
  admittedAt: timestamp("admitted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
}, (t) => [
  // Issue #42: the waitlist FIFO scan + admitted-count gate both filter on
  // admission_status ordered by created_at; index the pair for those reads.
  index("participants_admission_created_idx").on(
    t.admissionStatus,
    t.createdAt,
  ),
]);

// ---------------------------------------------------------------------------
// App settings (issue #42) — operator-tunable runtime config, no redeploy.
// ---------------------------------------------------------------------------

// A SINGLE-ROW settings table: one row, pinned by a fixed primary key, holds the
// live operator knobs. A single row (not key/value) keeps every setting typed at
// the column level and read in one query. `participantCap` is the admission cap
// (default 200); `autoAdmitEnabled` is the founder's "let users in" switch
// (default OFF → concierge mode, the cap is enforced and over-cap signups
// waitlist; ON → scale mode, new signups admit directly AND flipping it on drains
// the existing waitlist). The cap/decision read+write happens inside the same
// transaction as the admission gate so concurrent signups can't oversell.
/** The fixed primary key of the single app_settings row (issue #42). */
export const APP_SETTINGS_ID = "singleton";

export const appSettings = pgTable("app_settings", {
  // The single settings row is pinned to this exact id (see APP_SETTINGS_ID).
  id: text("id").primaryKey(),
  participantCap: integer("participant_cap").notNull().default(200),
  autoAdmitEnabled: boolean("auto_admit_enabled").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true })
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
  // Build #8: WhatsApp "new study" alert consent — a SEPARATE, explicit opt-in
  // from the DPDP data-consent above (DESIGN §6 default-off checkbox). Active
  // alert consent = acceptedAt non-null AND withdrawnAt null. The version pins the
  // alert-purpose-notice copy (bump on copy change); withdrawnAt is the audit
  // trail of an opt-out (we keep the record, just deactivate it). All NULLABLE so
  // the columns are a safe additive change on a non-empty consents table.
  whatsappAlertsAcceptedAt: timestamp("whatsapp_alerts_accepted_at", {
    withTimezone: true,
  }),
  whatsappAlertsConsentVersion: text("whatsapp_alerts_consent_version"),
  whatsappAlertsWithdrawnAt: timestamp("whatsapp_alerts_withdrawn_at", {
    withTimezone: true,
  }),
}, (t) => [
  // Build #8 P2: one consent row per participant. Onboarding already creates
  // exactly one, but the unique index makes that an invariant — so the alert
  // recheck (`getAlertRecheck`, a single-row read) is deterministic and the
  // fan-out can't double-count a participant via duplicate consent rows.
  uniqueIndex("consents_participant_id_idx").on(t.participantId),
]);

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
  // The discretionary EFFORT-BONUS in integer paise (build #7, DESIGN §7.1: ₹30
  // base + up to ₹20 bonus). `price_paise` keeps its existing meaning — the BASE
  // payout that auto-releases on a clean completion — and `bonus_paise` is the
  // additional, separately-gated leg. NOT NULL DEFAULT 0 is safe on the existing
  // non-empty `studies` table: every current study reads as base-only (no bonus)
  // until an operator sets one. A clean + quality-ok completion auto-releases the
  // bonus too; a flagged one withholds it to the operator queue.
  bonusPaise: bigint("bonus_paise", { mode: "bigint" })
    .notNull()
    .default(sql`0`),
  // The registered behavior export schema id for this study's task type (e.g.
  // "split_the_loot.v1"), the codebook the senu.export.v1 envelope projects each
  // completion's rawPayload through. NULLABLE: null = no schema bound, so the
  // envelope export refuses (the panel CSV export is unaffected). A study is one
  // task type, so one schema id governs all its completions — the export NEVER
  // takes a caller-supplied schema (that would silently mislabel the payload).
  behaviorSchemaId: text("behavior_schema_id"),
  // Study Studio (epic #87, build 5/5): the `GameTemplate` id this study was
  // launched from (e.g. "guess_the_price.v1"). NULLABLE: null for studies created
  // outside the studio (the seeded Split-the-Loot demo, hand-created studies). It
  // is the redundant-but-cheap denormalization of `current_spec_id`'s template;
  // the authoritative spec is the `study_specs` row `current_spec_id` points at.
  studyTemplateId: text("study_template_id"),
  // The CURRENT (live) authored spec for this study — a pointer into `study_specs`
  // (the spec versions table). NULLABLE: null = no spec bound (the legacy / non-
  // studio path). The DB-backed runtime resolves a study's spec by following this
  // pointer; a new launch INSERTs a `study_specs` row and re-points this column, so
  // the live spec is always the one row this references. FK is added in migration
  // 0015 (a deferred forward reference — `study_specs.study_id` points back here).
  currentSpecId: uuid("current_spec_id").references(
    (): AnyPgColumn => studySpecs.id,
  ),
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
  // Repeat-participant option (#121). DEFAULT FALSE = the existing behaviour: one
  // completion per participant per study (a returning participant who already
  // COMPLETED is blocked from a second completion). When TRUE, a participant who
  // already completed MAY start a fresh attempt and complete again (e.g. a recurring
  // weekly game). NOT NULL DEFAULT false is safe on the existing non-empty `studies`
  // table — every current study reads as non-repeatable, a strict no-op. The
  // per-completion budget cap (`target_completions`) still applies to EACH completion;
  // this only changes WHO/WHEN a reservation is allowed, and the arm a repeat lands
  // in is STICKY per participant (see `assignArm`/`armSeed`) so a between-subject A/B
  // is never contaminated within-subject.
  allowRepeatParticipants: boolean("allow_repeat_participants")
    .notNull()
    .default(false),
  // Reference (e.g. a secret-manager key id), never the secret itself.
  hmacSecretRef: text("hmac_secret_ref").notNull(),
  // Lock (operator "close to new participants"). NULL = open; a timestamp = the
  // moment an operator locked it. A locked study is hidden from the participant
  // task feed and startTask refuses to issue an attempt (study_locked); existing
  // completions/payouts are untouched. Reversible: unlock clears it back to NULL.
  // Composes with the budget cap — a study is closed when locked OR full.
  lockedAt: timestamp("locked_at", { withTimezone: true }),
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
    // Study Studio (epic #87, build 5/5): the SERVER-recorded play-START of a
    // first-party game runtime (Guess the Price), set when the game page is served.
    // The submit derives the anti-fast-play duration from this server clock — never
    // a client-supplied value (codex P1). NULLABLE: null until the game page records
    // it (and always null for external-iframe tasks, which carry their own duration
    // in the signed completion). This column REPLACES the process-local `globalThis`
    // play-start map (build #90 deferral): a column is multi-instance / restart safe,
    // where the in-process map randomly mis-measured duration across server instances.
    playStartedAt: timestamp("play_started_at", { withTimezone: true }),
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
    // #121: DENORMALIZED from the study at completion time so the partial unique
    // index below can be SELF-CONTAINED (a Postgres partial-index predicate can only
    // reference columns of its OWN table — it cannot reach into `studies`). Mirrors
    // the existing identity denormalization (participant_id/study_id/device_fingerprint)
    // whose comment notes dedup is enforced at the DB. DEFAULT false: every existing
    // completion row reads as non-repeatable, so the unique constraint still covers it.
    allowRepeatParticipants: boolean("allow_repeat_participants")
      .notNull()
      .default(false),
  },
  (t) => [
    // P0-2 + #121: one completion per participant per study — but ONLY for
    // non-repeatable studies. The unique index is PARTIAL on
    // `allow_repeat_participants = false`, so it still makes the DB the race-safe
    // dedup arbiter for every existing (default-off) study (a concurrent duplicate
    // that beats verifyCompletion's read-before-write guard is rejected with a unique
    // violation → duplicate_completion, no payout), while a repeat-enabled study's
    // rows are EXCLUDED from the constraint so the same participant can complete it
    // again. Default-off behaviour is byte-identical (the predicate covers all
    // existing rows); only an opt-in repeat study escapes the uniqueness.
    uniqueIndex("completions_participant_study_idx")
      .on(t.participantId, t.studyId)
      .where(sql`${t.allowRepeatParticipants} = false`),
    // Supports the isDeviceSeen join (P1-4): device dups within a study.
    index("completions_device_study_idx").on(t.deviceFingerprint, t.studyId),
    // Supports the per-study response-time aggregate on the PAYMENT PATH (#45,
    // getStudyResponseTimeStats: count/avg/stddev_samp of duration_s for a
    // study). Composite (study_id, duration_s) is index-only for that aggregate,
    // so the borderline check stays cheap as a study's completion count grows.
    index("completions_study_duration_idx").on(t.studyId, t.durationS),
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
    // Which leg of the completion's payout this row is (build #7). `base` is the
    // auto-released completion price; `bonus` is the gated effort-bonus leg, which
    // may sit in `held` until an operator approves it. Default `base` is safe on
    // existing single-leg rows.
    leg: payoutLegEnum("leg").notNull().default("base"),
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
  (t) => [
    index("payouts_state_idx").on(t.state),
    // At most ONE payout per (completion, leg) — a second base or bonus payout
    // for the same completion is a DB error, not a double-pay (build #7). The
    // bonus leg is also keyed by `<token>:bonus` on idempotency_key, so the
    // approve/auto-release path is idempotent at both seams.
    uniqueIndex("payouts_completion_leg_idx").on(t.completionId, t.leg),
  ],
);

// ---------------------------------------------------------------------------
// Bonus review audit (build #7) — every operator Approve-bonus / Re-flag action
// ---------------------------------------------------------------------------

// An immutable audit trail for the two operator actions on a completion's
// effort-bonus (DESIGN §7.1 manual review). `approve_bonus` releases a held
// bonus (held → created, settles like any payout); `reflag` pushes a clean
// completion back to the queue, HOLDING the (unpaid) bonus and recording a
// review — it never claws back already-`paid` base money (Phase-1 boundary).
export const bonusReviewActionEnum = pgEnum("bonus_review_action", [
  "approve_bonus",
  "reflag",
]);

export const bonusReviews = pgTable(
  "bonus_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    completionId: uuid("completion_id")
      .notNull()
      .references(() => completions.id),
    action: bonusReviewActionEnum("action").notNull(),
    // The operator who took the action (the build-#5 operator session subject).
    operator: text("operator").notNull(),
    // Optional free-text note (why re-flagged / approved).
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("bonus_reviews_completion_idx").on(t.completionId)],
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
// Notification outbox (build #8 — opt-in WhatsApp "new study" alerts)
// ---------------------------------------------------------------------------

// A DURABLE outbox: when a study is created/activated, one `pending` row is
// fanned out per opted-in, eligible participant; a re-runnable drain sends each
// (re-checking consent at send time) and marks it `sent`/`failed`/`cancelled`.
// The UNIQUE (participant, study, channel) index makes fan-out idempotent — a
// re-trigger inserts nothing new (a study alerts a participant at most ONCE per
// channel). State is indexed for the drain's pending scan. No raw/decrypted phone
// ever lands here — the contactable number is read (decrypted) from the
// participant row at send time, never copied onto the outbox.
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    participantId: uuid("participant_id")
      .notNull()
      .references(() => participants.id),
    studyId: uuid("study_id")
      .notNull()
      .references(() => studies.id),
    /** Delivery channel — e.g. 'whatsapp' (the Phase-1 channel). */
    channel: text("channel").notNull(),
    /** The approved message template name/identifier sent for this row. */
    template: text("template").notNull(),
    state: notificationStateEnum("state").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    // When a drain CLAIMED this row (state→`sending`). Null while `pending`. A
    // claim older than the lease is reclaimable (crashed drain). (build #8 P0)
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    // A FRESH token minted on every claim (build #8 P0 fix-2). Every terminal
    // mark (sent/failed/cancelled) is conditional on BOTH `state='sending'` AND
    // this exact token — so a slow drain whose lease expired and was reclaimed by
    // another drain can NEVER clobber the new claimant's row (cross-claim write).
    claimToken: text("claim_token"),
  },
  (t) => [
    // Fan-out dedup: at most ONE notification per (participant, study, channel).
    uniqueIndex("notifications_participant_study_channel_idx").on(
      t.participantId,
      t.studyId,
      t.channel,
    ),
    // The drain scans `pending` rows; index state for that sweep.
    index("notifications_state_idx").on(t.state),
  ],
);

// ---------------------------------------------------------------------------
// Respondent quality scoring (issue #43, epic #48) — SCHEMA-ONLY foundation.
// ---------------------------------------------------------------------------

// The orthogonal quality DIMENSIONS (research/respondent-quality-scoring.md §2).
// "Quality" is STUDY-RELATIVE — these are routing axes, never a good/bad ladder.
// Language is TWO SEPARATE axes (Tamil / English) — practical fluency per
// language, never collapsed into one. Demographics (collegeType/city/year/lang)
// are quota/CONTEXT variables, NOT dimensions — both councils were emphatic that
// college prestige must never become a hidden quality proxy, so they are absent
// here by design. This enum is additive; later tickets (#44/#46) read it.
export const qualityDimensionEnum = pgEnum("quality_dimension", [
  "identity_confidence", // one unique payable human
  "protocol_adherence", // follows instructions / protocol
  "attentive_deliberateness", // plausible effort vs task
  "language_comfort_ta", // practical Tamil fluency (separate axis)
  "language_comfort_en", // practical English fluency (separate axis)
  "expressive_richness", // useful free-text
  "local_context_salience", // lived TN student / city familiarity
  "reliability", // starts & finishes predictably (show-up)
  "device_session_stability", // completes heavy tasks
  "experimental_neutrality", // clean for randomized arms
]);

// Per-(participant, dimension) Bayesian quality profile (§3 Beta-Binomial, §5).
// `alpha`/`beta` are the Beta posterior params; `mean = alpha/(alpha+beta)` and
// `confidence = 1 - exp(-(alpha+beta-2)/n_conf)` grow with effective sample size.
// The DEFAULTS represent an UNOBSERVED prior: alpha=1, beta=1 (a flat Beta(1,1)),
// confidence=0, mean=0.5 — a brand-new respondent is mechanically UNCERTAIN, not
// BAD ("no good/bad users" — low routes, it never labels). `trait_mean` (stable
// traits: language, local-context — don't decay) and `recent_mean` (behavioral
// state: attentiveness, reliability — decays toward the cell prior) are nullable
// until that dimension distinguishes them. `last_observed_at` is null until the
// first observation. `source_mix` is a jsonb breakdown of where the posterior's
// evidence came from (e.g. onboarding seed vs behavioral completions). NOTHING in
// the live onboarding/completion/task flow reads or writes this yet (#44/#46).
export const participantQualityProfiles = pgTable(
  "participant_quality_profiles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // DPDP right-to-erasure (#46, resolving the #43-deferred decision): a quality
    // PROFILE is DERIVED PERSONAL data about the participant, so erasing the
    // participant MUST erase it. ON DELETE CASCADE makes a participant hard-delete
    // cascade into their profiles. (Studies are not erased per-participant, so the
    // observation's study FK stays no-action; only the participant link cascades.)
    participantId: uuid("participant_id")
      .notNull()
      .references(() => participants.id, { onDelete: "cascade" }),
    dimension: qualityDimensionEnum("dimension").notNull(),
    // Point estimate alpha/(alpha+beta). Default 0.5 = the flat Beta(1,1) prior.
    mean: doublePrecision("mean").notNull().default(0.5),
    // Surfaced SEPARATELY from the point estimate (§3): 0 = no effective sample.
    confidence: doublePrecision("confidence").notNull().default(0),
    // Beta posterior params. Default (1,1) = an unobserved, uninformative prior.
    alpha: doublePrecision("alpha").notNull().default(1),
    beta: doublePrecision("beta").notNull().default(1),
    // Stable-trait vs behavioral-state split (§3 different half-lives). Nullable:
    // only populated for dimensions that distinguish a non-decaying trait from a
    // decaying recent state.
    traitMean: doublePrecision("trait_mean"),
    recentMean: doublePrecision("recent_mean"),
    // Null until the first observation lands.
    lastObservedAt: timestamp("last_observed_at", { withTimezone: true }),
    // jsonb breakdown of the evidence sources behind this posterior.
    sourceMix: jsonb("source_mix").notNull().default(sql`'{}'::jsonb`),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // One profile per (participant, dimension) — the upsert conflict target.
    uniqueIndex("participant_quality_profiles_participant_dimension_idx").on(
      t.participantId,
      t.dimension,
    ),
  ],
);

// APPEND-ONLY audit log of every quality signal (§5). The DPDP "right to
// explanation" substrate — every profile score must be reconstructible from these
// rows, so they are NEVER updated or deleted in the normal flow (only an erasure
// request would touch them). `signal_kind` is a PLAIN TEXT column (NOT an enum) on
// purpose: the set of signal kinds GROWS as later tickets wire real signals.
// Expected values (documented here, not constrained): onboarding-derived seeds
// (e.g. "onboarding_instruction", "onboarding_open_text", "onboarding_scenario",
// "onboarding_tradeoff") and behavioral refiners from verified completions (e.g.
// "completion_attention", "completion_duration", "completion_text_richness",
// "issued_completed_ratio") plus fraud-flag down-weights. `study_id`/`attempt_id`/
// `completion_id` are nullable — an onboarding seed has no study/attempt. `value`
// is the observed signal o_d in [0,1]; `weight` is its reliability weight w (fraud
// flags drive w toward ~0.1 / 0, never discarded — Huber-style §3).
export const qualityObservations = pgTable(
  "quality_observations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // DPDP erasure (#46 — resolves the #43-deferred decision): an observation is
    // DERIVED PERSONAL data about the participant. Even though the log is
    // append-only in the NORMAL flow (never updated/deleted by scoring), a DPDP
    // right-to-erasure request is the one exception — erasing the participant MUST
    // erase their derived observations. So this FK is ON DELETE CASCADE. The
    // STUDY FK below stays no-action: studies are not erased per-participant, and
    // a study deletion must never silently drop another participant's audit rows.
    participantId: uuid("participant_id")
      .notNull()
      .references(() => participants.id, { onDelete: "cascade" }),
    // Nullable FK: an onboarding-seed observation has no study. NOT cascade —
    // studies aren't erased per-participant (see the participant FK note above).
    studyId: uuid("study_id").references(() => studies.id),
    // Nullable, NOT an FK by design — an attempt may be expired/pruned while the
    // audit row must survive (append-only); we keep the id for traceability only.
    attemptId: uuid("attempt_id"),
    completionId: uuid("completion_id"),
    dimension: qualityDimensionEnum("dimension").notNull(),
    // PLAIN TEXT (not an enum) — the signal-kind set grows in later tickets.
    signalKind: text("signal_kind").notNull(),
    // The observed signal o_d in [0,1].
    value: doublePrecision("value").notNull(),
    // The reliability weight w applied to this observation (Huber down-weighting).
    weight: doublePrecision("weight").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    metadata: jsonb("metadata").notNull().default(sql`'{}'::jsonb`),
  },
  (t) => [
    // The profile-reconstruction read: all observations for a (participant,
    // dimension), as the §5 right-to-explanation substrate.
    index("quality_observations_participant_dimension_idx").on(
      t.participantId,
      t.dimension,
    ),
    // Time-ordered scans (decay/recency windows, audits).
    index("quality_observations_observed_at_idx").on(t.observedAt),
    // Child-side index for the study_id FK so deleting/updating a study never
    // sequentially scans this append-only log (codex review #43).
    index("quality_observations_study_idx").on(t.studyId),
    // IDEMPOTENCY KEY (#46): at most ONE observation per (completion, dimension).
    // PARTIAL — only constrained `WHERE completion_id IS NOT NULL`, so onboarding /
    // non-completion seeds (completion_id null) stay unconstrained. This is what
    // makes the post-commit quality emission safe to REPLAY: a duplicate webhook
    // delivery hits this constraint, the idempotent append no-ops, and the pure
    // recompute fold never double-counts the completion.
    uniqueIndex("quality_observations_completion_dimension_idx")
      .on(t.completionId, t.dimension)
      .where(sql`${t.completionId} IS NOT NULL`),
  ],
);

// A versioned study TARGETING SPEC (§4 / §5) — a study declares its demand as
// weights/minimums/quotas over the quality vector. ONE versioned spec per study;
// later tickets read the LATEST (highest spec_version). All the spec bodies are
// jsonb so the matcher can evolve the shape without a migration: `quality_weights`
// (w_d per dimension), `minimums` (hard gates per dimension), `quotas` (demographic
// cell targets, e.g. city), `exploration_rate` (the §4 explore fraction). Nothing
// in `startTask` consults this yet — that wiring is a later ticket.
export const studyTargetingSpecs = pgTable(
  "study_targeting_specs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    studyId: uuid("study_id")
      .notNull()
      .references(() => studies.id),
    // Monotonic per-study version; the matcher reads the highest.
    specVersion: integer("spec_version").notNull(),
    quality_weights: jsonb("quality_weights").notNull().default(sql`'{}'::jsonb`),
    minimums: jsonb("minimums").notNull().default(sql`'{}'::jsonb`),
    quotas: jsonb("quotas").notNull().default(sql`'{}'::jsonb`),
    explorationRate: doublePrecision("exploration_rate").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // One spec per (study, version) — the upsert conflict target.
    uniqueIndex("study_targeting_specs_study_version_idx").on(
      t.studyId,
      t.specVersion,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Study Studio — authored experiment specs (epic #87, build 5/5)
// ---------------------------------------------------------------------------

/**
 * `study_specs` — the persisted, validated `StudySpec` (studySpec.ts) a Study
 * Studio launch authors for a study. One row per LAUNCHED VERSION of a study's
 * design: the `config` jsonb is the exact `StudySpec` the server-side
 * `preFlightCheck` accepted (never a client-supplied object — the launch handler
 * re-validates before insert). `studies.current_spec_id` points at the live row;
 * re-launching a study inserts a new (bumped-`version`) row and re-points it, so
 * the version history is retained and the runtime always reads the current spec.
 *
 * The spec is the SOURCE OF TRUTH the first-party runtime renders from (arms,
 * randomization, anchor params) and the export labels by — it does NOT replace
 * the study row's payout/lifecycle columns (price, lock, budget); those stay on
 * `studies`. The HMAC completion authority is untouched: a spec configures the
 * game, never the payout.
 */
export const studySpecs = pgTable(
  "study_specs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    studyId: uuid("study_id")
      .notNull()
      .references(() => studies.id),
    // The `GameTemplate` id this spec instantiates (e.g. "guess_the_price.v1").
    templateId: text("template_id").notNull(),
    // Monotonic per-study version; a re-launch inserts version+1 and re-points
    // `studies.current_spec_id`. The first launched spec is version 1.
    version: integer("version").notNull(),
    // The validated `StudySpec` (studySpec.ts) verbatim — the only object the
    // runtime/export read. Written ONLY after the server re-runs `preFlightCheck`.
    config: jsonb("config").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // One spec per (study, version) — the launch's version bump conflict target.
    uniqueIndex("study_specs_study_version_idx").on(t.studyId, t.version),
  ],
);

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
export type BonusReview = typeof bonusReviews.$inferSelect;
export type NewBonusReview = typeof bonusReviews.$inferInsert;
export type Notification = typeof notifications.$inferSelect;
export type NewNotification = typeof notifications.$inferInsert;
export type AppSettings = typeof appSettings.$inferSelect;
export type NewAppSettings = typeof appSettings.$inferInsert;
export type ParticipantQualityProfile =
  typeof participantQualityProfiles.$inferSelect;
export type NewParticipantQualityProfile =
  typeof participantQualityProfiles.$inferInsert;
export type QualityObservationRow =
  typeof qualityObservations.$inferSelect;
export type NewQualityObservationRow =
  typeof qualityObservations.$inferInsert;
export type StudyTargetingSpecRow =
  typeof studyTargetingSpecs.$inferSelect;
export type NewStudyTargetingSpecRow =
  typeof studyTargetingSpecs.$inferInsert;
export type StudySpecRow = typeof studySpecs.$inferSelect;
export type NewStudySpecRow = typeof studySpecs.$inferInsert;
