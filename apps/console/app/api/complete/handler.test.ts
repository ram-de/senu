import { describe, expect, it } from "vitest";
import {
  InMemoryQueue,
  checksumPayload,
  signPayload,
  type ApplyCompletionDeps,
  type AttemptRecord,
  type CompletionRecord,
  type CompletionServiceDeps,
  type FraudKind,
  type LedgerStore,
  type LedgerTx,
  type PayoutRecord,
  type StudyRecord,
  type VerifyCompletionDeps,
} from "@senu/core";
import { handleCompletion, SIGNATURE_HEADER, type CompletionHandlerDeps } from "./handler.js";

const SECRET = "console-test-secret";
const ACCOUNTS = { cost: "acct_cost", payout: "acct_payout" };

// --- inline in-memory fakes (no DB, no network) ---------------------------

function fakeLedger(): LedgerStore {
  const balances = new Map<string, bigint>();
  let seq = 0;
  const tx: LedgerTx = {
    async insertTxn(input) {
      void input;
      return { id: `txn_${++seq}` };
    },
    async insertEntries() {},
    async bumpBalance(accountId, delta) {
      balances.set(accountId, (balances.get(accountId) ?? 0n) + delta);
    },
    async getBalance(accountId) {
      return balances.get(accountId) ?? 0n;
    },
  };
  return { transaction: (fn) => fn(tx) };
}

interface CompletionState {
  completions: CompletionRecord[];
  payoutsByKey: Map<string, PayoutRecord>;
  fraud: { attemptId: string; kind: FraudKind }[];
}

function fakeCompletionDeps(state: CompletionState): CompletionServiceDeps {
  let seq = 0;
  return {
    async recordCompletion(input) {
      const rec: CompletionRecord = {
        id: `c_${++seq}`,
        attemptId: input.attemptId,
        token: input.token,
      };
      state.completions.push(rec);
      return rec;
    },
    async markAttemptCompleted() {},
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
}

function fakeVerifyDeps(
  study: StudyRecord,
  attempt: AttemptRecord,
  state: CompletionState,
): VerifyCompletionDeps {
  return {
    async getStudyById(id) {
      return id === study.id ? study : null;
    },
    async getAttemptByToken(token) {
      return token === attempt.token ? attempt : null;
    },
    async getCompletionByAttemptId(attemptId) {
      return state.completions.find((c) => c.attemptId === attemptId) ?? null;
    },
    async hasCompletionForParticipantStudy() {
      return false;
    },
    async isDeviceSeen() {
      return false;
    },
    async isPhoneSeen() {
      return false;
    },
    async isVpaSeen() {
      return false;
    },
    async getParticipantHashes() {
      return { phoneHash: "ph", vpaHash: null };
    },
  };
}

function buildDeps(): { deps: CompletionHandlerDeps; state: CompletionState; queue: InMemoryQueue } {
  const study: StudyRecord = {
    id: "study_1",
    mode: "data_collection",
    armField: null,
    armValues: null,
    minTimeS: 30,
    hmacSecret: SECRET,
  };
  const attempt: AttemptRecord = {
    id: "attempt_1",
    participantId: "participant_1",
    studyId: "study_1",
    token: "senu_tok_1",
    arm: null,
    status: "issued",
    expiresAt: new Date(Date.now() + 3_600_000),
  };
  const state: CompletionState = {
    completions: [],
    payoutsByKey: new Map(),
    fraud: [],
  };
  const queue = new InMemoryQueue();
  const apply: ApplyCompletionDeps = {
    completion: fakeCompletionDeps(state),
    ledger: fakeLedger(),
    queue,
  };
  const deps: CompletionHandlerDeps = {
    verify: fakeVerifyDeps(study, attempt, state),
    apply,
    amountPaise: 5000n,
    accounts: ACCOUNTS,
  };
  return { deps, state, queue };
}

function validBody(token = "senu_tok_1") {
  const payload = { choice: "split" };
  const body = {
    attempt_id: "attempt_1",
    token,
    arm: null,
    attention: true,
    duration_s: 45,
    payload_checksum: checksumPayload(payload),
    payload,
    nonce: "nonce-1",
    device_fingerprint: null,
  };
  return { rawBody: JSON.stringify(body), signature: signPayload(SECRET, body) };
}

// --- tests ----------------------------------------------------------------

describe("POST /api/complete (handler)", () => {
  it("returns 200, writes a completion, and enqueues a payout for a valid request", async () => {
    const { deps, state, queue } = buildDeps();
    const { rawBody, signature } = validBody();

    const res = await handleCompletion({ rawBody, signature }, deps);

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(state.completions).toHaveLength(1);
    expect(state.payoutsByKey.size).toBe(1);
    expect(queue.jobsNamed("payout.process")).toHaveLength(1);
  });

  it("rejects a bad signature with 401 and writes NO row / NO payout", async () => {
    const { deps, state, queue } = buildDeps();
    const { rawBody } = validBody();

    const res = await handleCompletion({ rawBody, signature: "deadbeef" }, deps);

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ ok: false, reason: "bad_signature" });
    expect(state.completions).toHaveLength(0);
    expect(state.payoutsByKey.size).toBe(0);
    expect(queue.jobs).toHaveLength(0);
  });

  it("rejects a missing signature header with 400", async () => {
    const { deps } = buildDeps();
    const { rawBody } = validBody();
    const res = await handleCompletion({ rawBody, signature: null }, deps);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ ok: false, reason: "missing_signature" });
  });

  it("flags fraud and returns 422 on a too-fast completion, with no payout", async () => {
    const { deps, state, queue } = buildDeps();
    const payload = { choice: "split" };
    const body = {
      attempt_id: "attempt_1",
      token: "senu_tok_1",
      arm: null,
      attention: true,
      duration_s: 2,
      payload_checksum: checksumPayload(payload),
      payload,
      nonce: "n",
      device_fingerprint: null,
    };
    const rawBody = JSON.stringify(body);
    const signature = signPayload(SECRET, body);

    const res = await handleCompletion({ rawBody, signature }, deps);

    expect(res.status).toBe(422);
    expect(res.body).toEqual({ ok: false, reason: "too_fast" });
    expect(state.fraud).toEqual([{ attemptId: "attempt_1", kind: "too_fast" }]);
    expect(state.payoutsByKey.size).toBe(0);
    expect(queue.jobs).toHaveLength(0);
  });

  it("is idempotent across two valid posts of the same token", async () => {
    const { deps, state, queue } = buildDeps();
    const { rawBody, signature } = validBody();

    await handleCompletion({ rawBody, signature }, deps);
    // Second post: verify would normally reject as token_used, but even if the
    // attempt were re-issued, the payout key guarantees a single payout.
    const second = await handleCompletion({ rawBody, signature }, deps);

    // Second is rejected as a replay (attempt still 'issued' in this fake, but
    // a completion now exists for the attempt → duplicate_completion).
    expect(second.status).toBe(422);
    expect(state.payoutsByKey.size).toBe(1);
    expect(queue.jobsNamed("payout.process")).toHaveLength(1);
  });

  it("exposes the canonical signature header name", () => {
    expect(SIGNATURE_HEADER).toBe("x-senu-signature");
  });
});
