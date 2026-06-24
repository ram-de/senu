import { describe, expect, it } from "vitest";
import {
  DuplicateCompletionError,
  InMemoryQueue,
  checksumPayload,
  signPayload,
  type ApplyCompletionDeps,
  type AttemptRecord,
  type CompletionRecord,
  type CompletionServiceDeps,
  type CompletionStore,
  type CompletionTx,
  type FraudKind,
  type PayoutRecord,
  type StudyRecord,
  type VerifyCompletionDeps,
} from "@senu/core";
import { handleCompletion, SIGNATURE_HEADER, type CompletionHandlerDeps } from "./handler.js";

const SECRET = "console-test-secret";
const ACCOUNTS = { cost: "acct_cost", payout: "acct_payout" };

// --- inline in-memory fakes (no DB, no network) ---------------------------

interface CompletionState {
  completions: CompletionRecord[];
  payoutsByKey: Map<string, PayoutRecord>;
  fraud: { attemptId: string; kind: FraudKind }[];
}

interface CompletionDepsOptions {
  /** Force the UNIQUE(participant_id, study_id) violation (P0-2). */
  duplicateParticipantStudy?: Set<string>;
  /** Per-study economics carried on the study record (build #7 P1a): when set,
   * verify normalizes them and the handler pays the STUDY's base/bonus, not env. */
  studyPricePaise?: bigint;
  studyBonusPaise?: bigint;
}

// One transactional money-mutation store (P0-1): writes go to a staging copy
// that is discarded on throw (rollback) and promoted on success (commit).
function fakeCompletionDeps(
  state: CompletionState,
  opts: CompletionDepsOptions = {},
): CompletionServiceDeps {
  const balances = new Map<string, bigint>();
  let seq = 0;

  const store: CompletionStore = {
    async transaction<T>(fn: (tx: CompletionTx) => Promise<T>): Promise<T> {
      const stagedCompletions = [...state.completions];
      const stagedPayouts = new Map(state.payoutsByKey);
      const stagedBalances = new Map(balances);

      const tx: CompletionTx = {
        async recordCompletion(input) {
          const psKey = `${input.dedup.participantId}:${input.dedup.studyId}`;
          if (opts.duplicateParticipantStudy?.has(psKey)) {
            throw new DuplicateCompletionError();
          }
          const rec: CompletionRecord = {
            id: `c_${++seq}`,
            attemptId: input.attemptId,
            token: input.token,
          };
          stagedCompletions.push(rec);
          return rec;
        },
        async markAttemptCompleted() {},
        async enqueuePayout(input) {
          const existing = stagedPayouts.get(input.idempotencyKey);
          if (existing) return { payout: existing, created: false };
          const payout: PayoutRecord = {
            id: `p_${++seq}`,
            completionId: input.completionId,
            participantId: input.participantId,
            amountPaise: input.amountPaise,
            state: input.state ?? "created",
            leg: input.leg ?? "base",
            utr: null,
            idempotencyKey: input.idempotencyKey,
          };
          stagedPayouts.set(input.idempotencyKey, payout);
          return { payout, created: true };
        },
        async insertTxn() {
          return { id: `txn_${++seq}` };
        },
        async insertEntries() {},
        async bumpBalance(accountId, delta) {
          stagedBalances.set(
            accountId,
            (stagedBalances.get(accountId) ?? 0n) + delta,
          );
        },
        async getBalance(accountId) {
          return stagedBalances.get(accountId) ?? 0n;
        },
      };

      const result = await fn(tx); // throws ⇒ staging discarded (rollback).

      // Commit.
      state.completions.splice(0, state.completions.length, ...stagedCompletions);
      state.payoutsByKey.clear();
      for (const [k, v] of stagedPayouts) state.payoutsByKey.set(k, v);
      balances.clear();
      for (const [k, v] of stagedBalances) balances.set(k, v);
      return result;
    },
  };

  return {
    store,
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
    async getStudyResponseTimeStats() {
      // Empty distribution (count 0) ⇒ pre-warmup ⇒ never borderline (#45); the
      // handler tests assert money/leg behavior, not the borderline z-score.
      return { count: 0, mean: 0, stddev: 0 };
    },
    // #121: no repeat studies in these handler tests ⇒ no prior arm to anchor to.
    async getPriorArmForParticipantStudy() {
      return null;
    },
  };
}

function buildDeps(opts: CompletionDepsOptions = {}): {
  deps: CompletionHandlerDeps;
  state: CompletionState;
  queue: InMemoryQueue;
} {
  const study: StudyRecord = {
    id: "study_1",
    mode: "data_collection",
    armField: null,
    armValues: null,
    minTimeS: 30,
    hmacSecret: SECRET,
    // Build #7 P1a: when the test supplies per-study economics, the completion
    // must pay THESE (via verify→normalized), not the env fallback.
    ...(opts.studyPricePaise !== undefined
      ? { pricePaise: opts.studyPricePaise }
      : {}),
    ...(opts.studyBonusPaise !== undefined
      ? { bonusPaise: opts.studyBonusPaise }
      : {}),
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
    completion: fakeCompletionDeps(state, opts),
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
  it("pays the STUDY's base + effort-bonus (build #7 P1a) even when the env bonus is unset", async () => {
    // The study carries ₹50 base + ₹20 bonus; deps.bonusPaise (env) is unset.
    // Pre-fix this produced NO bonus row (env-driven); now it must create the
    // bonus leg at the study's amount.
    const { deps, state } = buildDeps({
      studyPricePaise: 5000n,
      studyBonusPaise: 2000n,
    });
    const { rawBody, signature } = validBody();

    const res = await handleCompletion({ rawBody, signature }, deps);

    expect(res.status).toBe(200);
    expect((res.body as { bonusPayoutId: string | null }).bonusPayoutId).not
      .toBeNull();
    expect((res.body as { bonusState: string | null }).bonusState).toBe(
      "created",
    );
    // Two payout legs: base at 5000, bonus at the study's 2000 (not env).
    const amounts = [...state.payoutsByKey.values()]
      .map((p) => p.amountPaise)
      .sort((a, b) => Number(a - b));
    expect(amounts).toEqual([2000n, 5000n]);
  });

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

  it("rejects a bad signature with 401 (opaque reason) and writes NO row / NO payout", async () => {
    const { deps, state, queue } = buildDeps();
    const { rawBody } = validBody();

    const res = await handleCompletion({ rawBody, signature: "deadbeef" }, deps);

    expect(res.status).toBe(401);
    // P2: opaque reason — must not reveal that the token WAS valid.
    expect(res.body).toEqual({ ok: false, reason: "unauthorized" });
    expect(state.completions).toHaveLength(0);
    expect(state.payoutsByKey.size).toBe(0);
    expect(queue.jobs).toHaveLength(0);
  });

  // P2: a caller must not be able to use the response to tell a VALID token with
  // a bad signature apart from an UNKNOWN token. Both are 401 with an identical
  // opaque body, so they cannot be used as a token-existence oracle.
  it("makes unknown_token and bad_signature indistinguishable (no token oracle)", async () => {
    // (a) valid token, bad signature.
    const a = buildDeps();
    const { rawBody: validRaw } = validBody("senu_tok_1");
    const badSig = await handleCompletion(
      { rawBody: validRaw, signature: "deadbeef" },
      a.deps,
    );

    // (b) unknown token, correctly signed for that body.
    const b = buildDeps();
    const payload = { choice: "split" };
    const unknownBody = {
      attempt_id: "attempt_1",
      token: "senu_tok_DOES_NOT_EXIST",
      arm: null,
      attention: true,
      duration_s: 45,
      payload_checksum: checksumPayload(payload),
      payload,
      nonce: "nonce-1",
      device_fingerprint: null,
    };
    const unknown = await handleCompletion(
      {
        rawBody: JSON.stringify(unknownBody),
        signature: signPayload(SECRET, unknownBody),
      },
      b.deps,
    );

    expect(badSig.status).toBe(unknown.status);
    expect(badSig.body).toEqual(unknown.body);
    expect(badSig.body).toEqual({ ok: false, reason: "unauthorized" });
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

  // P0-2: a concurrent duplicate that beats verifyCompletion's read-before-write
  // guard hits the DB UNIQUE(participant_id, study_id) constraint. The handler
  // returns 422 duplicate_completion with NO payout and NO queued job.
  it("returns 422 duplicate_completion with no payout when the unique constraint fires", async () => {
    const { deps, state, queue } = buildDeps({
      duplicateParticipantStudy: new Set(["participant_1:study_1"]),
    });
    const { rawBody, signature } = validBody();

    const res = await handleCompletion({ rawBody, signature }, deps);

    expect(res.status).toBe(422);
    expect(res.body).toEqual({ ok: false, reason: "duplicate_completion" });
    // Full rollback: no completion, no payout, no job.
    expect(state.completions).toHaveLength(0);
    expect(state.payoutsByKey.size).toBe(0);
    expect(queue.jobs).toHaveLength(0);
  });

  it("exposes the canonical signature header name", () => {
    expect(SIGNATURE_HEADER).toBe("x-senu-signature");
  });

  // #46: best-effort, post-commit quality emission. A quality-store error must be
  // SWALLOWED — the HTTP 200 + payout are returned regardless (the participant is
  // paid no matter the scoring outcome). verifyCompletion/applyCompletion unchanged.
  it("swallows a quality-emission error: payout + 200 still returned", async () => {
    const { deps, state, queue } = buildDeps();
    const throwingQuality: NonNullable<CompletionHandlerDeps["quality"]> = {
      quality: {
        // emit() runs everything inside transaction(): run the callback so the
        // failure surfaces from a real operation (appendObservationIfNew) the way
        // production would, then gets swallowed by the route's best-effort wrapper.
        async transaction(fn) {
          return fn(this);
        },
        async lockProfile() {},
        async getProfile() {
          return null;
        },
        async listProfiles() {
          return [];
        },
        async upsertProfile() {
          throw new Error("should not reach upsert");
        },
        async appendObservation() {
          throw new Error("boom");
        },
        async appendObservationIfNew() {
          throw new Error("quality store exploded");
        },
        async listObservations() {
          return [];
        },
        async getLatestTargetingSpec() {
          return null;
        },
        async upsertTargetingSpec() {
          throw new Error("nope");
        },
      },
      async getStudyResponseTimeStats() {
        return { count: 0, mean: 0, stddev: 0 };
      },
    };
    const { rawBody, signature } = validBody();

    const res = await handleCompletion(
      { rawBody, signature },
      { ...deps, quality: throwingQuality },
    );

    // The quality error never propagates: the money path's result is intact.
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(state.completions).toHaveLength(1);
    expect(state.payoutsByKey.size).toBe(1);
    expect(queue.jobsNamed("payout.process")).toHaveLength(1);
  });
});
