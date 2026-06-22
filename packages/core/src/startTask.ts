import { DEFAULT_TOKEN_TTL_MS, issueAttemptToken } from "./tokens.js";
import type { PayoutState } from "./repos.js";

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
  /**
   * The budget cap: max verified completions this study is paying for. `null` =
   * uncapped (pre-cap behaviour). When set, `startTask` reserves a slot at token
   * issuance and refuses (`study_full`) once the study is FULL — so a student is
   * told "full" BEFORE doing any work, never after.
   */
  targetCompletions: number | null;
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
  /**
   * ATOMICALLY reserve a slot + persist a freshly-issued `issued` attempt
   * (build: study budget cap). The store does a count-and-insert in ONE
   * transaction (the Drizzle impl locks the study row `FOR UPDATE`, counts
   * `completed + live-issued`, and inserts only if under `targetCompletions`),
   * so concurrent starts can't oversell the budget — this is the slot
   * RESERVATION. `targetCompletions === null` means uncapped: insert
   * unconditionally (pre-cap behaviour, no count). On a full study it returns
   * `{ ok: false }` and writes NOTHING.
   *
   * SAME-PARTICIPANT REUSE IS HANDLED HERE, under the lock: if the participant
   * already has a live attempt for this study, the store RETURNS IT (reused:true)
   * instead of inserting a second one. startTask's pre-check (`getLiveAttempt`)
   * catches the common sequential re-open; this in-transaction re-check closes the
   * concurrent same-participant race so two near-simultaneous starts can't burn
   * two budget slots (codex P1).
   *
   * Counting uses a GRACE window below `now` (`RESERVATION_GRACE_MS`): an attempt
   * counts as live-issued if `status = 'issued'` AND `expires_at > now - grace`.
   * The grace covers the window between an attempt's expiry and the commit of a
   * completion that was accepted just before expiry — without it, a concurrent
   * start in that window would see the slot as free and oversell by one when the
   * in-flight completion lands (codex P0). Truly-abandoned tokens still free their
   * slot, just `grace` after expiry instead of exactly at it.
   */
  reserveAttempt(input: {
    participantId: string;
    studyId: string;
    token: string;
    /** Null at start for a Mode-A experiment (the task declares the arm). */
    arm: string | null;
    expiresAt: Date;
    /** The cap to enforce; null = uncapped (insert unconditionally). */
    targetCompletions: number | null;
    /** The current time. The store derives the grace cutoff (now - grace) for
     * counting live-issued, and uses `now` strictly for the reuse re-check. */
    now: Date;
  }): Promise<
    | { ok: true; id: string; token: string; expiresAt: Date; reused: boolean }
    | { ok: false; reason: "study_full" }
  >;
}

/**
 * Grace below `now` for counting a slot as still reserved after its token's
 * expiry. Must exceed the worst-case latency between a completion being ACCEPTED
 * by `verifyCompletion` (which happens before expiry) and its row COMMITTING — so
 * a completion racing expiry never lets a concurrent start oversell the budget
 * (codex P0). 10 minutes dwarfs real commit latency (sub-second) while being
 * negligible against the 2h token TTL.
 */
export const RESERVATION_GRACE_MS = 10 * 60 * 1000;

export interface StartTaskInput {
  participantId: string;
  studyId: string;
  /** Where Senu's completion redirect points (DESIGN §7 — `senulabs.ai/complete`). */
  completeBaseUrl?: string;
  ttlMs?: number;
  now?: () => Date;
  randomToken?: () => string;
}

export type StartTaskReason =
  | "study_not_found"
  | "already_completed"
  | "study_full";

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

  // ATOMIC reservation (build: study budget cap). The store counts
  // `completed + live-issued` and inserts the attempt in one transaction, so two
  // concurrent starts at N-1 can never both reserve the Nth+1 slot. A full study
  // refuses HERE, at token issuance, before the participant does any work — the
  // reservation is the guarantee; we never reject a COMPLETED task for being
  // over-cap (a student who did the work is always paid — see verifyCompletion).
  // Uncapped (targetCompletions === null) inserts unconditionally, exactly as
  // before. This also closes the known startTask reuse race (#11): the
  // count-and-insert is atomic, not a read-before-write guard.
  const reserved = await store.reserveAttempt({
    participantId: input.participantId,
    studyId: input.studyId,
    token: issued.token,
    arm: null, // Mode A: arm declared by the task at completion (§7.3).
    expiresAt: issued.expiresAt,
    targetCompletions: study.targetCompletions,
    now: now(),
  });

  if (!reserved.ok) return { ok: false, reason: reserved.reason };

  // Use the token/expiry the store actually persisted: on a concurrent
  // same-participant race it may have returned an EXISTING live attempt
  // (reused) rather than the freshly-minted token, so the launch URL must carry
  // the persisted token — not `issued.token`, which was never written.
  return {
    ok: true,
    attemptId: reserved.id,
    token: reserved.token,
    expiresAt: reserved.expiresAt,
    taskUrl: study.taskUrl,
    launchUrl: buildLaunchUrl(study.taskUrl, reserved.token, completeBaseUrl),
    reused: reserved.reused,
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
  /** The BASE payout state (the bonus is a separate leg, surfaced in earnings). */
  payoutState: PayoutState | null;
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
  /**
   * The study's discretionary effort-bonus in paise (build #7 `studies.bonusPaise`);
   * `0n` when the study has none. Surfaced to the participant UP FRONT — a "+₹X
   * bonus" chip on the card and a prominent block on the brief — so a student knows
   * the bonus exists and how to earn it BEFORE playing (founder ask). Like every
   * pre-settlement amount it renders marigold, never payout-green (DESIGN §9).
   */
  bonusPaise: bigint;
  minTimeS: number;
  /**
   * True when the study's budget is full (completed + live-issued ≥ target) —
   * the participant can't start it (build: study budget cap). The card is shown
   * greyed with a calm "Full" state, never started. Always false for an
   * uncapped study. The reward chip still renders marigold, never
   * payout-green (DESIGN §9).
   */
  full: boolean;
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

/** One paid/pending entry in the passbook tape. The BASE leg is the headline
 * amount; the effort-bonus (build #7) rides alongside as its own honest state. */
export interface EarningEntry {
  completionId: string;
  studyTitle: string;
  /** The BASE payout amount in paise (the study price). */
  amountPaise: bigint;
  verifiedAt: Date;
  /** The BASE payout state. Only `paid` is payout-green eligible (§9). */
  payoutState: AttemptStatusView["payoutState"];
  utr: string | null;
  /**
   * The EFFORT-BONUS leg (build #7), or null when the study has no bonus. A
   * held/created/processing bonus is NOT confirmed money — it stays in ink until
   * it actually settles (`paid` with a UTR), never payout-green (§9).
   */
  bonus: EarningBonus | null;
}

/** The effort-bonus slice of an earning entry (build #7). */
export interface EarningBonus {
  amountPaise: bigint;
  /**
   * `held`     — withheld for operator review (ink/amber, never green).
   * `created`/`processing` — released, on its way (ink, "pending").
   * `paid`     — settled with a UTR — the ONLY bonus state allowed payout-green.
   */
  payoutState: PayoutState;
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
    // BASE is always owed once verified — it counts toward earned (ink) and,
    // when `paid`, toward confirmed (the ONLY green figure, §9).
    totalEarned += e.amountPaise;
    if (isPaid(e.payoutState)) totalConfirmed += e.amountPaise;

    // The effort-bonus (build #7): a HELD bonus is not yet owed (it may never be
    // paid), so it is EXCLUDED from "earned" — it shows separately as pending
    // review, never as money you've earned. A released bonus (created/processing)
    // is owed → counts toward earned (ink). Only a `paid` bonus is confirmed.
    if (e.bonus && e.bonus.payoutState !== "held") {
      totalEarned += e.bonus.amountPaise;
      if (isPaid(e.bonus.payoutState)) totalConfirmed += e.bonus.amountPaise;
    }
  }
  return {
    entries,
    totalEarnedPaise: totalEarned,
    totalConfirmedPaise: totalConfirmed,
  };
}
