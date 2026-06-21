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

export interface CompletionServiceDeps {
  recordCompletion(input: {
    attemptId: string;
    token: string;
    payloadChecksum: string;
    durationS: number;
    attentionPass: boolean;
    arm: string | null;
    rawPayload: unknown;
  }): Promise<CompletionRecord>;
  markAttemptCompleted(attemptId: string): Promise<void>;
  /**
   * Insert a payout idempotently keyed by `idempotencyKey` (the completion
   * token, A6). Must return the existing row on key collision and never insert
   * a second row.
   */
  enqueuePayout(input: {
    completionId: string;
    participantId: string;
    amountPaise: bigint;
    idempotencyKey: string;
  }): Promise<{ payout: PayoutRecord; created: boolean }>;
  flagFraud(attemptId: string, kind: FraudKind): Promise<void>;
}
