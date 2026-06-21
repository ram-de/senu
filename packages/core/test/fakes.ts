import type {
  ApplyCompletionDeps,
  AttemptRecord,
  CompletionRecord,
  CompletionServiceDeps,
  FraudKind,
  LedgerLeg,
  LedgerStore,
  LedgerTx,
  PayoutRecord,
  StudyRecord,
  VerifyCompletionDeps,
} from "../src/index.js";
import { InMemoryQueue } from "../src/index.js";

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
  };
}

// ---------------------------------------------------------------------------
// In-memory completion-service deps (payout idempotency on key)
// ---------------------------------------------------------------------------

export interface FakeCompletionState {
  completions: CompletionRecord[];
  completedAttempts: string[];
  payoutsByKey: Map<string, PayoutRecord>;
  fraud: { attemptId: string; kind: FraudKind }[];
}

export function createFakeCompletionDeps(): {
  deps: CompletionServiceDeps;
  state: FakeCompletionState;
} {
  const state: FakeCompletionState = {
    completions: [],
    completedAttempts: [],
    payoutsByKey: new Map(),
    fraud: [],
  };
  let seq = 0;

  const deps: CompletionServiceDeps = {
    async recordCompletion(input) {
      const rec: CompletionRecord = {
        id: `c_${++seq}`,
        attemptId: input.attemptId,
        token: input.token,
      };
      state.completions.push(rec);
      return rec;
    },
    async markAttemptCompleted(attemptId) {
      state.completedAttempts.push(attemptId);
    },
    async enqueuePayout(input) {
      const existing = state.payoutsByKey.get(input.idempotencyKey);
      if (existing) return { payout: existing, created: false };
      const payout: PayoutRecord = {
        id: `p_${++seq}`,
        completionId: input.completionId,
        participantId: input.participantId,
        amountPaise: input.amountPaise,
        state: "created",
        utr: null,
        idempotencyKey: input.idempotencyKey,
      };
      state.payoutsByKey.set(input.idempotencyKey, payout);
      return { payout, created: true };
    },
    async flagFraud(attemptId, kind) {
      state.fraud.push({ attemptId, kind });
    },
  };

  return { deps, state };
}

export function createFakeApplyDeps(): {
  deps: ApplyCompletionDeps;
  completionState: FakeCompletionState;
  ledgerState: FakeLedgerState;
  queue: InMemoryQueue;
} {
  const { deps: completion, state: completionState } =
    createFakeCompletionDeps();
  const { store: ledger, state: ledgerState } = createFakeLedgerStore();
  const queue = new InMemoryQueue();
  return {
    deps: { completion, ledger, queue },
    completionState,
    ledgerState,
    queue,
  };
}
