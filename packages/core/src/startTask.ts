import { DEFAULT_TOKEN_TTL_MS, issueAttemptToken } from "./tokens.js";

/**
 * Start a task — issue a one-time attempt token (ARCHITECTURE.md A1 / sequencing
 * step 3, DESIGN §8.1). Pure orchestration over an injected `TaskStore` seam: it
 *
 *   1. refuses to start a study the participant has already COMPLETED,
 *   2. refuses if a LIVE (issued + unexpired) attempt already exists — reusing it
 *      instead of minting a duplicate token,
 *   3. otherwise issues a fresh token, persists an `issued` attempt with an expiry,
 *      and returns the launch URL (task URL + `?participant_id=TOKEN` + a completion
 *      redirect back to `senulabs.ai/complete`).
 *
 * EXPERIMENT ARM AT START — Split the Loot is an **experiment in Mode A** (§7.3):
 * the task self-randomizes and DECLARES its arm in the completion payload. Senu
 * does not assign the arm, so the attempt is issued with `arm = null`; the value
 * is validated + tagged only at completion (`verifyCompletion`). For a Mode-B
 * study Senu would assign here — out of Phase-1 scope (ARCHITECTURE.md: Mode A only).
 *
 * The opaque token is the SOLE payout/data authority's key (A6). A spoofed launch
 * URL can never pay: only the S2S HMAC webhook + `verifyCompletion` write a row.
 */

export interface StartTaskStudy {
  id: string;
  taskUrl: string;
}

export interface LiveAttempt {
  id: string;
  token: string;
  expiresAt: Date;
}

/** The IO seam for starting a task (Drizzle-backed in @senu/db; faked in tests). */
export interface TaskStore {
  /** The study to launch, or null if it doesn't exist. */
  getStudyForStart(studyId: string): Promise<StartTaskStudy | null>;
  /** Has this (participant, study) already produced a verified completion? */
  hasCompletedStudy(participantId: string, studyId: string): Promise<boolean>;
  /** The participant's live (issued + unexpired) attempt for this study, if any. */
  getLiveAttempt(
    participantId: string,
    studyId: string,
    now: Date,
  ): Promise<LiveAttempt | null>;
  /** Persist a freshly-issued `issued` attempt. */
  createAttempt(input: {
    participantId: string;
    studyId: string;
    token: string;
    /** Null at start for a Mode-A experiment (the task declares the arm). */
    arm: string | null;
    expiresAt: Date;
  }): Promise<{ id: string }>;
}

export interface StartTaskInput {
  participantId: string;
  studyId: string;
  /** Where Senu's completion redirect points (DESIGN §7 — `senulabs.ai/complete`). */
  completeBaseUrl?: string;
  ttlMs?: number;
  now?: () => Date;
  randomToken?: () => string;
}

export type StartTaskReason = "study_not_found" | "already_completed";

export interface StartTaskFailure {
  ok: false;
  reason: StartTaskReason;
}

export interface StartTaskSuccess {
  ok: true;
  attemptId: string;
  token: string;
  expiresAt: Date;
  /** Bare third-party task URL (no token) — for reference / display. */
  taskUrl: string;
  /** The full launch URL the runner loads: task + token + completion redirect. */
  launchUrl: string;
  /** True when an existing live attempt was reused rather than a new token minted. */
  reused: boolean;
}

export type StartTaskResult = StartTaskSuccess | StartTaskFailure;

/** Default completion redirect base (DESIGN §7 / §8.1). */
export const DEFAULT_COMPLETE_BASE_URL = "https://senulabs.ai/complete";

/**
 * Build the launch URL: `<taskUrl>?participant_id=<token>&redirect=<complete?token=…>`.
 * `participant_id` is the contract field the task reads (DESIGN §8.1); we also
 * append the completion redirect so the task can bounce the user back to Senu.
 */
export function buildLaunchUrl(
  taskUrl: string,
  token: string,
  completeBaseUrl: string,
): string {
  const url = new URL(taskUrl);
  url.searchParams.set("participant_id", token);
  const complete = new URL(completeBaseUrl);
  complete.searchParams.set("token", token);
  url.searchParams.set("redirect", complete.toString());
  return url.toString();
}

export async function startTask(
  input: StartTaskInput,
  store: TaskStore,
): Promise<StartTaskResult> {
  const now = input.now ?? (() => new Date());
  const completeBaseUrl = input.completeBaseUrl ?? DEFAULT_COMPLETE_BASE_URL;

  const study = await store.getStudyForStart(input.studyId);
  if (!study) return { ok: false, reason: "study_not_found" };

  // Refuse a re-start of an already-completed study (one-per-task, §8.1).
  if (await store.hasCompletedStudy(input.participantId, input.studyId)) {
    return { ok: false, reason: "already_completed" };
  }

  // Reuse a live (issued + unexpired) attempt rather than minting a second token
  // — a participant who re-opens the brief should resume, not double-issue.
  const live = await store.getLiveAttempt(
    input.participantId,
    input.studyId,
    now(),
  );
  if (live) {
    return {
      ok: true,
      attemptId: live.id,
      token: live.token,
      expiresAt: live.expiresAt,
      taskUrl: study.taskUrl,
      launchUrl: buildLaunchUrl(study.taskUrl, live.token, completeBaseUrl),
      reused: true,
    };
  }

  // Mint a fresh token. We need an attempt id to bind the token's fingerprint, so
  // we generate the attempt id-less token and persist it; the binding fingerprint
  // is debug-only (tokens.ts) and trust rests on the attempts row, not the string.
  const issued = issueAttemptToken({
    participantId: input.participantId,
    studyId: input.studyId,
    // The attempt id isn't known until insert; use a stable placeholder for the
    // debug fingerprint. Binding is enforced by the row, not the prefix (A1).
    attemptId: `${input.participantId}:${input.studyId}`,
    ttlMs: input.ttlMs ?? DEFAULT_TOKEN_TTL_MS,
    now,
    ...(input.randomToken ? { randomToken: input.randomToken } : {}),
  });

  const attempt = await store.createAttempt({
    participantId: input.participantId,
    studyId: input.studyId,
    token: issued.token,
    arm: null, // Mode A: arm declared by the task at completion (§7.3).
    expiresAt: issued.expiresAt,
  });

  return {
    ok: true,
    attemptId: attempt.id,
    token: issued.token,
    expiresAt: issued.expiresAt,
    taskUrl: study.taskUrl,
    launchUrl: buildLaunchUrl(study.taskUrl, issued.token, completeBaseUrl),
    reused: false,
  };
}

// ---------------------------------------------------------------------------
// Task status read model (the runner polls this on return, DESIGN §8.1)
// ---------------------------------------------------------------------------

/**
 * The status a participant's runner polls after returning from the task — does the
 * attempt have a verified completion yet, and what payout state? Payout-green is
 * only earned by a `paid` state (DESIGN §9 refuse list); everything before that is
 * "money on its way".
 */
export interface AttemptStatusView {
  attemptStatus: "issued" | "completed" | "rejected" | "expired";
  completed: boolean;
  /** Per-completion payout amount in paise once a completion exists. */
  amountPaise: bigint | null;
  payoutState:
    | "created"
    | "approved"
    | "processing"
    | "paid"
    | "failed"
    | "reversed"
    | null;
}

export interface TaskStatusStore {
  /**
   * Resolve attempt status for `token`, but ONLY if the attempt belongs to
   * `participantId`. Scoping the lookup to the session participant closes an
   * IDOR: a token is a secret, but possession alone must not let participant A
   * read participant B's completion/payout state (codex P1). A non-owned or
   * unknown token returns null (indistinguishable — no token oracle).
   */
  getAttemptStatus(
    token: string,
    participantId: string,
  ): Promise<AttemptStatusView | null>;
}

export type TaskStatusResult =
  | { ok: true; status: AttemptStatusView }
  | { ok: false; reason: "unknown_token" };

export async function getTaskStatus(
  token: string,
  participantId: string,
  store: TaskStatusStore,
): Promise<TaskStatusResult> {
  const status = await store.getAttemptStatus(token, participantId);
  if (!status) return { ok: false, reason: "unknown_token" };
  return { ok: true, status };
}

// ---------------------------------------------------------------------------
// Task-list read model (the real Home, DESIGN §6 / step 5)
// ---------------------------------------------------------------------------

/** A study card for the task list — already filtered to "available to this user". */
export interface TaskCard {
  studyId: string;
  title: string;
  pricePaise: bigint;
  minTimeS: number;
}

export interface TaskListStore {
  /** Studies the participant has NOT completed (available tasks only, §6). */
  listAvailableStudies(participantId: string): Promise<TaskCard[]>;
}

export async function listAvailableTasks(
  participantId: string,
  store: TaskListStore,
): Promise<TaskCard[]> {
  return store.listAvailableStudies(participantId);
}

// ---------------------------------------------------------------------------
// Earnings / passbook read model (DESIGN §6 component 4 + §9 payout-green rule)
// ---------------------------------------------------------------------------

/** One paid/pending entry in the passbook tape. */
export interface EarningEntry {
  completionId: string;
  studyTitle: string;
  amountPaise: bigint;
  verifiedAt: Date;
  payoutState: AttemptStatusView["payoutState"];
  utr: string | null;
}

/**
 * The earnings view. `totalConfirmedPaise` counts ONLY money in a `paid` payout
 * state — the number that may render in payout-green (§9). `totalEarnedPaise` is
 * everything verified (paid or in-flight) — the "you've earned" figure, shown in
 * ink, not green, until the rupees actually land.
 */
export interface EarningsView {
  entries: EarningEntry[];
  /** Σ of every verified completion's amount (paid + in-flight). Ink, not green. */
  totalEarnedPaise: bigint;
  /** Σ of only `paid` completions. The ONLY figure allowed payout-green (§9). */
  totalConfirmedPaise: bigint;
}

export interface EarningsStore {
  listEarnings(participantId: string): Promise<EarningEntry[]>;
}

/** Is a payout state "real money in the account" (payout-green eligible, §9)? */
export function isPaid(state: AttemptStatusView["payoutState"]): boolean {
  return state === "paid";
}

export async function getEarnings(
  participantId: string,
  store: EarningsStore,
): Promise<EarningsView> {
  const entries = await store.listEarnings(participantId);
  let totalEarned = 0n;
  let totalConfirmed = 0n;
  for (const e of entries) {
    totalEarned += e.amountPaise;
    if (isPaid(e.payoutState)) totalConfirmed += e.amountPaise;
  }
  return {
    entries,
    totalEarnedPaise: totalEarned,
    totalConfirmedPaise: totalConfirmed,
  };
}
