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
  | "approved"
  | "processing"
  | "paid"
  | "failed"
  | "reversed";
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
  utr: string | null;
  idempotencyKey: string;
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
