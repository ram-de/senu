import type {
  ApplyCompletionDeps,
  AttemptRecord,
  CompletionRecord,
  CompletionServiceDeps,
  CompletionStore,
  CompletionTx,
  FraudKind,
  LedgerLeg,
  LedgerStore,
  LedgerTx,
  PayoutRecord,
  StudyRecord,
  VerifyCompletionDeps,
} from "../src/index.js";
import { DuplicateCompletionError, InMemoryQueue } from "../src/index.js";

// ---------------------------------------------------------------------------
// In-memory ledger store (no DB). Mimics one DB transaction + balance cache.
// ---------------------------------------------------------------------------

export interface FakeLedgerState {
  txns: { id: string; kind: string; ref: string | null }[];
  entries: (LedgerLeg & { txnId: string; currency: string })[];
  balances: Map<string, bigint>;
}

export function createFakeLedgerStore(): {
  store: LedgerStore;
  state: FakeLedgerState;
} {
  const state: FakeLedgerState = {
    txns: [],
    entries: [],
    balances: new Map(),
  };
  let seq = 0;

  const tx: LedgerTx = {
    async insertTxn(input) {
      const id = `txn_${++seq}`;
      state.txns.push({ id, kind: input.kind, ref: input.ref });
      return { id };
    },
    async insertEntries(txnId, legs, currency) {
      for (const leg of legs) state.entries.push({ ...leg, txnId, currency });
    },
    async bumpBalance(accountId, delta) {
      state.balances.set(accountId, (state.balances.get(accountId) ?? 0n) + delta);
    },
    async getBalance(accountId) {
      return state.balances.get(accountId) ?? 0n;
    },
  };

  // Synchronous fake "transaction": runs fn against the single tx object. Real
  // atomicity is the Drizzle impl's job; here we just need the seam.
  const store: LedgerStore = {
    transaction(fn) {
      return fn(tx);
    },
  };

  return { store, state };
}

// ---------------------------------------------------------------------------
// In-memory verify deps
// ---------------------------------------------------------------------------

export interface FakeWorldOptions {
  study: StudyRecord;
  attempt: AttemptRecord;
  participantHashes?: { phoneHash: string; vpaHash: string | null };
  seenDevices?: Set<string>;
  seenPhones?: Set<string>;
  seenVpas?: Set<string>;
  completedAttemptIds?: Set<string>;
  completedParticipantStudy?: Set<string>;
  /**
   * The study's EXISTING completion durations (seconds) — the distribution the
   * borderline z-score (#45) is computed against. The fake derives count / mean
   * / sample-stddev from this array exactly as the Drizzle `stddev_samp`
   * aggregate would (n−1 denominator; <2 rows ⇒ stddev 0). Omitted ⇒ empty
   * distribution (count 0 ⇒ never borderline). Alternatively pass
   * `responseTimeStats` to inject the aggregate directly.
   */
  studyDurations?: number[];
  /** Inject the response-time aggregate directly (overrides `studyDurations`). */
  responseTimeStats?: { count: number; mean: number; stddev: number };
  /** #121: the arm a PRIOR completion by this participant+study was recorded under
   * (the sticky-arm anchor). Null/omitted ⇒ no prior completion (first attempt). */
  priorArmForParticipantStudy?: string | null;
}

/** Sample (n−1) stats over durations, mirroring SQL `count/avg/stddev_samp`. */
function sampleStats(durations: number[]): {
  count: number;
  mean: number;
  stddev: number;
} {
  const count = durations.length;
  if (count === 0) return { count: 0, mean: 0, stddev: 0 };
  const mean = durations.reduce((a, b) => a + b, 0) / count;
  // stddev_samp is NULL (→ 0) for a single row; sample variance needs n−1.
  if (count < 2) return { count, mean, stddev: 0 };
  const variance =
    durations.reduce((acc, d) => acc + (d - mean) ** 2, 0) / (count - 1);
  return { count, mean, stddev: Math.sqrt(variance) };
}

export function createFakeVerifyDeps(
  opts: FakeWorldOptions,
): VerifyCompletionDeps {
  const completedAttempts = opts.completedAttemptIds ?? new Set<string>();
  const completedPS = opts.completedParticipantStudy ?? new Set<string>();
  return {
    async getStudyById(id) {
      return id === opts.study.id ? opts.study : null;
    },
    async getAttemptByToken(token) {
      return token === opts.attempt.token ? opts.attempt : null;
    },
    async getCompletionByAttemptId(attemptId) {
      return completedAttempts.has(attemptId)
        ? { id: `c_${attemptId}`, attemptId, token: "" }
        : null;
    },
    async hasCompletionForParticipantStudy(participantId, studyId) {
      return completedPS.has(`${participantId}:${studyId}`);
    },
    async isDeviceSeen(fp) {
      return opts.seenDevices?.has(fp) ?? false;
    },
    async isPhoneSeen(phoneHash) {
      return opts.seenPhones?.has(phoneHash) ?? false;
    },
    async isVpaSeen(vpaHash) {
      return opts.seenVpas?.has(vpaHash) ?? false;
    },
    async getParticipantHashes() {
      return opts.participantHashes ?? null;
    },
    async getStudyResponseTimeStats() {
      return opts.responseTimeStats ?? sampleStats(opts.studyDurations ?? []);
    },
    async getPriorArmForParticipantStudy() {
      return opts.priorArmForParticipantStudy ?? null;
    },
  };
}

// ---------------------------------------------------------------------------
// In-memory completion store (ONE transactional money mutation, P0-1).
//
// The fake `store.transaction(fn)` models real DB atomicity: every write goes
// to a STAGING copy of the state; if `fn` throws, the staging copy is discarded
// (rollback) and the committed state is untouched; if `fn` resolves, staging is
// promoted to committed (commit). This lets a test assert full rollback when the
// payout insert throws mid-transaction.
// ---------------------------------------------------------------------------

export interface FakeCompletionState {
  completions: (CompletionRecord & {
    participantId: string;
    studyId: string;
    deviceFingerprint: string | null;
  })[];
  completedAttempts: string[];
  payoutsByKey: Map<string, PayoutRecord>;
  /** Ledger txns + entries + balances written through the SAME shared tx. */
  ledger: FakeLedgerState;
  fraud: { attemptId: string; kind: FraudKind }[];
}

function emptyCompletionState(): FakeCompletionState {
  return {
    completions: [],
    completedAttempts: [],
    payoutsByKey: new Map(),
    ledger: { txns: [], entries: [], balances: new Map() },
    fraud: [],
  };
}

function cloneCompletionState(s: FakeCompletionState): FakeCompletionState {
  return {
    completions: [...s.completions],
    completedAttempts: [...s.completedAttempts],
    payoutsByKey: new Map(s.payoutsByKey),
    ledger: {
      txns: [...s.ledger.txns],
      entries: [...s.ledger.entries],
      balances: new Map(s.ledger.balances),
    },
    fraud: [...s.fraud],
  };
}

export interface FakeCompletionOptions {
  /** When set, `recordCompletion` throws DuplicateCompletionError for this
   * (participantId, studyId) — simulating the DB UNIQUE violation (P0-2). */
  duplicateParticipantStudy?: Set<string>;
  /** When true, `enqueuePayout` throws mid-transaction (proves rollback). */
  throwOnPayoutInsert?: boolean;
}

export function createFakeCompletionDeps(opts: FakeCompletionOptions = {}): {
  deps: CompletionServiceDeps;
  state: FakeCompletionState;
} {
  const committed = emptyCompletionState();
  let seq = 0;

  const store: CompletionStore = {
    async transaction<T>(fn: (tx: CompletionTx) => Promise<T>): Promise<T> {
      // Staging copy — discarded on throw (rollback), promoted on success.
      const staging = cloneCompletionState(committed);

      const tx: CompletionTx = {
        async recordCompletion(input) {
          const psKey = `${input.dedup.participantId}:${input.dedup.studyId}`;
          if (opts.duplicateParticipantStudy?.has(psKey)) {
            throw new DuplicateCompletionError();
          }
          const rec = {
            id: `c_${++seq}`,
            attemptId: input.attemptId,
            token: input.token,
            participantId: input.dedup.participantId,
            studyId: input.dedup.studyId,
            deviceFingerprint: input.dedup.deviceFingerprint,
          };
          staging.completions.push(rec);
          return { id: rec.id, attemptId: rec.attemptId, token: rec.token };
        },
        async markAttemptCompleted(attemptId) {
          staging.completedAttempts.push(attemptId);
        },
        async enqueuePayout(input) {
          if (opts.throwOnPayoutInsert) {
            throw new Error("simulated payout insert failure");
          }
          const existing = staging.payoutsByKey.get(input.idempotencyKey);
          if (existing) return { payout: existing, created: false };
          const payout: PayoutRecord = {
            id: `p_${++seq}`,
            completionId: input.completionId,
            participantId: input.participantId,
            amountPaise: input.amountPaise,
            // Build #7: honor the leg + the requested initial state (a withheld
            // bonus is inserted directly in `held`).
            state: input.state ?? "created",
            leg: input.leg ?? "base",
            utr: null,
            idempotencyKey: input.idempotencyKey,
          };
          staging.payoutsByKey.set(input.idempotencyKey, payout);
          return { payout, created: true };
        },
        // Ledger ops write through the same staged tx.
        async insertTxn(input) {
          const id = `txn_${++seq}`;
          staging.ledger.txns.push({ id, kind: input.kind, ref: input.ref });
          return { id };
        },
        async insertEntries(txnId, legs, currency) {
          for (const leg of legs) {
            staging.ledger.entries.push({ ...leg, txnId, currency });
          }
        },
        async bumpBalance(accountId, delta) {
          staging.ledger.balances.set(
            accountId,
            (staging.ledger.balances.get(accountId) ?? 0n) + delta,
          );
        },
        async getBalance(accountId) {
          return staging.ledger.balances.get(accountId) ?? 0n;
        },
      };

      const result = await fn(tx); // throws ⇒ staging discarded (rollback).

      // Commit: promote staging into the committed state in place.
      committed.completions.splice(
        0,
        committed.completions.length,
        ...staging.completions,
      );
      committed.completedAttempts.splice(
        0,
        committed.completedAttempts.length,
        ...staging.completedAttempts,
      );
      committed.payoutsByKey.clear();
      for (const [k, v] of staging.payoutsByKey) {
        committed.payoutsByKey.set(k, v);
      }
      committed.ledger.txns.splice(
        0,
        committed.ledger.txns.length,
        ...staging.ledger.txns,
      );
      committed.ledger.entries.splice(
        0,
        committed.ledger.entries.length,
        ...staging.ledger.entries,
      );
      committed.ledger.balances.clear();
      for (const [k, v] of staging.ledger.balances) {
        committed.ledger.balances.set(k, v);
      }
      return result;
    },
  };

  const deps: CompletionServiceDeps = {
    store,
    async flagFraud(attemptId, kind) {
      committed.fraud.push({ attemptId, kind });
    },
  };

  return { deps, state: committed };
}

export function createFakeApplyDeps(opts: FakeCompletionOptions = {}): {
  deps: ApplyCompletionDeps;
  completionState: FakeCompletionState;
  ledgerState: FakeLedgerState;
  queue: InMemoryQueue;
} {
  const { deps: completion, state: completionState } =
    createFakeCompletionDeps(opts);
  const queue = new InMemoryQueue();
  return {
    deps: { completion, queue },
    completionState,
    // Ledger state now lives inside the shared completion store.
    ledgerState: completionState.ledger,
    queue,
  };
}
