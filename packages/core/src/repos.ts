/**
 * Injected repository interfaces — the IO seam (ARCHITECTURE.md A1).
 *
 * All core logic (ledger, verifyCompletion, completionService) is pure with
 * respect to IO: it only ever touches the database through these interfaces.
 * `packages/db` provides a Drizzle-backed implementation; tests provide an
 * in-memory fake. Neither core nor its tests ever open a socket.
 */

// ---------------------------------------------------------------------------
// Shared value shapes (decoupled from Drizzle row types so core has no DB dep)
// ---------------------------------------------------------------------------

export type LedgerBook = "cash" | "payout" | "cost";
export type LedgerDirection = "debit" | "credit";
export type PayoutState =
  | "created"
  // `held` (build #7) — a withheld effort-bonus leg awaiting operator action.
  // No cost/liability recognized, no provider call, no cash leg until released.
  | "held"
  | "approved"
  | "processing"
  | "paid"
  | "failed"
  | "reversed";

/**
 * Which leg of a completion's payout a row is (build #7). The `base` leg is the
 * study's `pricePaise`, auto-released on a clean completion as today. The `bonus`
 * leg is the discretionary effort-bonus (`bonusPaise`): auto-released alongside
 * the base on a clean + quality-ok completion, but WITHHELD in `held` when the
 * completion is flagged — only an operator `Approve bonus` releases it.
 */
export type PayoutLeg = "base" | "bonus";
export type FraudKind =
  | "too_fast"
  | "attention_fail"
  | "device_dup"
  | "phone_dup"
  | "vpa_dup"
  | "velocity";
export type AttemptStatus = "issued" | "completed" | "rejected" | "expired";
export type StudyMode = "data_collection" | "experiment";

export interface StudyRecord {
  id: string;
  mode: StudyMode;
  armField: string | null;
  armValues: string[] | null;
  minTimeS: number;
  /** The HMAC secret material itself (resolved from `hmacSecretRef` upstream). */
  hmacSecret: string;
  /**
   * The study's BASE payout in integer paise (build #7). Optional so in-memory
   * verify fakes may omit it; when present it is the source of truth for the
   * completion's base amount (the env amount is only a fallback).
   */
  pricePaise?: bigint;
  /** The study's discretionary EFFORT-BONUS in integer paise (build #7). 0/absent
   * ⇒ base-only. Source of truth for the bonus leg (env is only a fallback). */
  bonusPaise?: bigint;
  /**
   * #121: does this study allow a participant to complete it more than once?
   * Optional (default/absent ⇒ false) so in-memory verify fakes may omit it. When
   * FALSE (the default), `verifyCompletion`'s per-study identity dedup gates
   * (participant/study, phone, device, vpa) stand — the existing one-completion-per-
   * participant behaviour. When TRUE, those per-study gates are skipped so a returning
   * participant can complete again; the per-ATTEMPT dedup (one completion per attempt)
   * and every payout/quality gate are untouched (money path byte-identical).
   */
  allowRepeatParticipants?: boolean;
}

export interface AttemptRecord {
  id: string;
  participantId: string;
  studyId: string;
  token: string;
  arm: string | null;
  status: AttemptStatus;
  expiresAt: Date;
}

export interface CompletionRecord {
  id: string;
  attemptId: string;
  token: string;
}

export interface PayoutRecord {
  id: string;
  completionId: string;
  participantId: string;
  amountPaise: bigint;
  state: PayoutState;
  /** `base` (auto-released price) or `bonus` (gated effort-bonus). Build #7. */
  leg: PayoutLeg;
  utr: string | null;
  idempotencyKey: string;
  /** The provider-side payout id once `createPayout` has run; null before. */
  providerRef?: string | null;
}

// ---------------------------------------------------------------------------
// Ledger persistence
// ---------------------------------------------------------------------------

export interface LedgerLeg {
  accountId: string;
  direction: LedgerDirection;
  amountPaise: bigint;
}

export interface PostedTxn {
  txnId: string;
  legs: LedgerLeg[];
}

/**
 * The ledger writes all legs of a txn in ONE database transaction and updates
 * the balance cache atomically inside the same transaction (A4). Implementations
 * must run `fn` inside a real DB transaction.
 */
export interface LedgerStore {
  transaction<T>(fn: (tx: LedgerTx) => Promise<T>): Promise<T>;
}

export interface LedgerTx {
  insertTxn(input: { kind: string; ref: string | null }): Promise<{ id: string }>;
  insertEntries(
    txnId: string,
    legs: LedgerLeg[],
    currency: string,
  ): Promise<void>;
  /** Atomically add `delta` (signed) paise to an account's cached balance. */
  bumpBalance(accountId: string, delta: bigint): Promise<void>;
  getBalance(accountId: string): Promise<bigint>;
}

// ---------------------------------------------------------------------------
// verifyCompletion dependencies
// ---------------------------------------------------------------------------

export interface VerifyCompletionDeps {
  getStudyById(studyId: string): Promise<StudyRecord | null>;
  /** Look up an attempt by its one-time token. */
  getAttemptByToken(token: string): Promise<AttemptRecord | null>;
  /** Has this attempt already been completed (one-per-task guard)? */
  getCompletionByAttemptId(attemptId: string): Promise<CompletionRecord | null>;
  /** Has this (participant, study) pair already produced any completion? */
  hasCompletionForParticipantStudy(
    participantId: string,
    studyId: string,
  ): Promise<boolean>;
  /** Device-fingerprint uniqueness lookup; null/empty fingerprint ⇒ skip. */
  isDeviceSeen(deviceFingerprint: string, studyId: string): Promise<boolean>;
  /** Phone-hash uniqueness lookup for this study. */
  isPhoneSeen(phoneHash: string, studyId: string): Promise<boolean>;
  /** UPI/VPA-hash uniqueness lookup for this study (#8). */
  isVpaSeen(vpaHash: string, studyId: string): Promise<boolean>;
  /** Resolve the participant's identity hashes for dup checks. */
  getParticipantHashes(
    participantId: string,
  ): Promise<{ phoneHash: string; vpaHash: string | null } | null>;
  /**
   * The study's response-time distribution over its existing completions — a SQL
   * aggregate (`count(*)`, `avg(duration_s)`, sample `stddev_samp(duration_s)`).
   * Used on the SUCCESS path only to compute the `borderline` (effort-bonus
   * withhold) z-score (#45). The `completions` rows ARE the distribution of
   * LEGITIMATE response times (rejected attempts never create a row). Reads only;
   * never mutates. Empty study ⇒ `{ count: 0, mean: 0, stddev: 0 }`.
   */
  getStudyResponseTimeStats(
    studyId: string,
  ): Promise<{ count: number; mean: number; stddev: number }>;
  /**
   * #121 STICKY-ARM AUTHORITY: the arm of any PRIOR completion by this participant
   * for this study, or null if none exists. Used ONLY for a repeat-enabled experiment
   * to ENFORCE the sticky invariant at the completion authority — a repeat attempt's
   * declared arm MUST match the participant's first-recorded arm, so even a Mode-A /
   * external task that self-declares its arm can never put the same person in two
   * arms (within-subject contamination). For a non-repeat study this is never called
   * (the per-study dedup already blocks a 2nd completion), so the default path is a
   * strict no-op. Returns the arm string (e.g. "calm"/"urgent") or null.
   */
  getPriorArmForParticipantStudy(
    participantId: string,
    studyId: string,
  ): Promise<string | null>;
}

// ---------------------------------------------------------------------------
// completionService dependencies
// ---------------------------------------------------------------------------

/** The denormalized identity columns persisted on a completion row for
 * race-safe DB-level dedup (P0-2). All copied from the attempt/participant. */
export interface CompletionDedupKeys {
  participantId: string;
  studyId: string;
  /** Null when the runner supplied no fingerprint. */
  deviceFingerprint: string | null;
  /** The completion token (denormalized from the attempt). */
  token: string;
  /**
   * #121: the study's repeat-participant flag, DENORMALIZED onto the completion row
   * so the partial unique index (`completions_participant_study_idx WHERE
   * allow_repeat_participants = false`) can be self-contained. Optional (default
   * false) so existing callers/fakes that build a dedup key are untouched and keep
   * the one-completion-per-participant constraint.
   */
  allowRepeatParticipants?: boolean;
}

export interface RecordCompletionInput {
  attemptId: string;
  token: string;
  payloadChecksum: string;
  durationS: number;
  attentionPass: boolean;
  arm: string | null;
  rawPayload: unknown;
  dedup: CompletionDedupKeys;
}

export interface EnqueuePayoutInput {
  completionId: string;
  participantId: string;
  amountPaise: bigint;
  idempotencyKey: string;
  /** Which leg this payout is (build #7). Defaults to `base` when omitted. */
  leg?: PayoutLeg;
  /**
   * Initial state (build #7). A withheld effort-bonus is inserted directly in
   * `held` (no ledger backing, no enqueue) until an operator approves it; the
   * base leg and an auto-released bonus use the default `created`.
   */
  state?: Extract<PayoutState, "created" | "held">;
}

/**
 * Raised by `recordCompletion` when the DB rejects an insert that would violate
 * the UNIQUE(participant_id, study_id) constraint (P0-2). The race-safe dedup
 * guard: instead of read-before-write, we let the database be the arbiter and
 * translate the violation into a clean `duplicate_completion` outcome (no
 * payout) rather than a 500.
 */
export class DuplicateCompletionError extends Error {
  constructor(message = "completion already exists for this participant/study") {
    super(message);
    this.name = "DuplicateCompletionError";
  }
}

/**
 * The money-mutation seam (P0-1). `applyCompletion` runs the ENTIRE mutation
 * — record completion + mark attempt completed + ledger cost txn + payout
 * upsert — inside ONE `store.transaction(...)` so it is all-or-nothing. The
 * Drizzle impl opens a real Postgres transaction; the in-memory fake models a
 * transaction that rolls back its staged writes on throw.
 *
 * The queue enqueue is deliberately NOT part of this interface: you cannot roll
 * back a queue, so it happens AFTER commit in `applyCompletion`.
 */
export interface CompletionStore {
  transaction<T>(fn: (tx: CompletionTx) => Promise<T>): Promise<T>;
}

/**
 * The transaction handle shared by all four money writes. Extends `LedgerTx`
 * so the ledger cost txn (`postInTx`) writes through the SAME DB transaction as
 * the completion + payout rows.
 */
export interface CompletionTx extends LedgerTx {
  /** Insert the completion row (with denormalized dedup columns). Throws
   * `DuplicateCompletionError` on the UNIQUE(participant_id, study_id) clash. */
  recordCompletion(input: RecordCompletionInput): Promise<CompletionRecord>;
  markAttemptCompleted(attemptId: string): Promise<void>;
  /**
   * Insert a payout idempotently keyed by `idempotencyKey` (the completion
   * token, A6). Must return the existing row on key collision and never insert
   * a second row.
   */
  enqueuePayout(
    input: EnqueuePayoutInput,
  ): Promise<{ payout: PayoutRecord; created: boolean }>;
}

export interface CompletionServiceDeps {
  /** The single transactional money-mutation boundary (P0-1). */
  store: CompletionStore;
  /** Fraud flags are written OUTSIDE the money txn (on a rejected attempt there
   * is no money mutation to bind them to). */
  flagFraud(attemptId: string, kind: FraudKind): Promise<void>;
}

// ---------------------------------------------------------------------------
// Payout state-machine persistence (build #4 — the money-OUT engine)
// ---------------------------------------------------------------------------

/**
 * Cost-recognition ledger accounts (build #7 bonus release). Recognizing the
 * bonus cost+liability mirrors `applyCompletion`'s completion-cost txn: debit
 * `cost` (expense up), credit `payout` (we now owe the participant the bonus).
 * Posted ONLY when a held bonus is released `held → created`, and REVERSED when a
 * still-unsettled bonus is re-held — never for a bonus that already settled.
 */
export interface CostAccountIds {
  cost: string;
  payout: string;
}

/** Settlement ledger accounts the payout state machine posts against (A4). */
export interface SettlementAccountIds {
  /**
   * Payout liability — the SAME account `applyCompletion` credited when it
   * recognized the cost (the money Senu owes the participant until paid).
   */
  payout: string;
  /**
   * Cash / bank-out — the source account money actually leaves from when a
   * payout settles (RazorpayX-funded). Debited as the liability clears.
   */
  cash: string;
}

/**
 * The payout state-machine seam (build #4). The `created → processing` advance is
 * a plain row update; the terminal advances (`processing → paid|failed|reversed`)
 * MUST post a ledger settlement in the SAME DB transaction as the state change,
 * so we can never end up "marked paid but the books didn't move" (A4). Hence the
 * terminal transition runs inside `transaction(fn)`, whose tx handle extends
 * `LedgerTx` so `postInTx` writes through the same Postgres transaction.
 */
export interface PayoutStore {
  /** Read a payout by id (no lock) — used to decide processability. */
  getById(payoutId: string): Promise<PayoutRecord | null>;
  /** Read a payout by its provider-side ref (the webhook references this). */
  getByProviderRef(providerRef: string): Promise<PayoutRecord | null>;
  /**
   * Read the BONUS-leg payout for a completion, or null if none exists (build
   * #7). The operator actions resolve the held/created bonus from the completion
   * the console shows.
   */
  getBonusByCompletion(completionId: string): Promise<PayoutRecord | null>;
  /**
   * Advance `created → processing` and persist the provider ref. A no-op (returns
   * false) if the row is not in `created` (idempotent / state guard) — so two
   * racing processors can never both create a provider payout.
   */
  markProcessing(payoutId: string, providerRef: string): Promise<boolean>;
  /**
   * Apply a terminal transition (`paid` / `failed` / `reversed`) AND post its
   * ledger settlement atomically. `fn` receives the locked current row + a tx
   * handle; it decides whether the transition is legal (never advance backward,
   * idempotent on replay) and returns the outcome. Returning `null` from `fn`
   * means "no-op" and the transaction still commits cleanly.
   */
  transition<T>(
    payoutId: string,
    fn: (current: PayoutRecord, tx: PayoutTx) => Promise<T>,
  ): Promise<T>;
  /**
   * Sweep payouts stuck in `created` with no provider ref (the durable
   * fast-path-miss recovery, build #6). Bounded by `limit`.
   */
  listCreatedWithoutProviderRef(limit: number): Promise<PayoutRecord[]>;
  /** List `processing` payouts (with a provider ref) for the reconciler poll. */
  listProcessing(limit: number): Promise<PayoutRecord[]>;
}

/** Tx handle for a terminal transition: ledger writes + the state/utr update. */
export interface PayoutTx extends LedgerTx {
  /** Persist the terminal state (+ utr on `paid`). */
  setState(payoutId: string, state: PayoutState, utr: string | null): Promise<void>;
}
