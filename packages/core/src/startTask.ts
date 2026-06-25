import { DEFAULT_TOKEN_TTL_MS, issueAttemptToken } from "./tokens.js";
import type { PayoutState } from "./repos.js";
import {
  QUALITY_DIMENSIONS,
  type QualityDimension,
  type QualityStore,
} from "./quality.js";
import { effectiveSampleSize } from "./qualityScoring.js";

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
  /**
   * Operator lock: `null` = open; a timestamp = the moment an operator closed the
   * study to new participants. When set, `startTask` refuses (`study_locked`) — a
   * defense-in-depth write gate behind the feed's hide. Existing completions /
   * payouts are untouched; clearing it back to `null` re-opens the study.
   */
  lockedAt: Date | null;
  /**
   * #121: when TRUE, a participant who already COMPLETED this study may start a
   * fresh attempt and complete again (e.g. a recurring weekly game). DEFAULT
   * FALSE (omitted ⇒ false) is the existing one-completion-per-participant
   * behaviour — the `already_completed` gate stands. The budget reservation
   * (`targetCompletions`) still applies per completion either way; this only
   * relaxes WHO/WHEN a reservation is allowed.
   */
  allowRepeatParticipants?: boolean;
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
    | {
        ok: true;
        id: string;
        token: string;
        expiresAt: Date;
        reused: boolean;
        /** The study's task URL read UNDER the reservation lock — the launch URL
         *  MUST be built from this, not a value read before the lock, so a
         *  concurrent frozen-field edit can't yield a stale launch URL. */
        taskUrl: string;
      }
    | { ok: false; reason: "study_full" }
    // The study was deleted in the window between startTask's pre-read and this
    // reservation's `FOR UPDATE` lock (operator delete of a 0-completion study).
    // Surfaced as a typed miss — mapped to the same `study_not_found` the pre-read
    // returns — never an unhandled throw / 500.
    | { ok: false; reason: "study_not_found" }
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
  | "study_full"
  | "study_locked"
  // The participant does not meet the study's quality-as-eligibility minimums
  // (epic #115). UNLIKE the task-list filter (a fail-OPEN routing aid that only
  // hides a card), this is a fail-CLOSED WRITE gate: a direct start of a gated
  // study the participant isn't eligible for is refused here, so eligibility
  // cannot be bypassed by POSTing the studyId. Only set when a `quality` store is
  // injected AND the study carries a parsed targeting spec the participant fails.
  | "not_eligible";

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
  quality?: TaskListQualityStore,
): Promise<StartTaskResult> {
  const now = input.now ?? (() => new Date());
  const completeBaseUrl = input.completeBaseUrl ?? DEFAULT_COMPLETE_BASE_URL;

  const study = await store.getStudyForStart(input.studyId);
  if (!study) return { ok: false, reason: "study_not_found" };

  // Operator-locked study: closed to new participants. The feed already hides it;
  // this is the defense-in-depth write gate so a stale/direct link can't still
  // mint an attempt. Existing completions/payouts are untouched.
  if (study.lockedAt) return { ok: false, reason: "study_locked" };

  // Refuse a re-start of an already-completed study (one-per-task, §8.1) — UNLESS
  // the study allows repeat participants (#121). When repeats are allowed, a
  // returning participant who already completed MAY start a fresh attempt and
  // complete again; the budget cap (`targetCompletions`) is still enforced per
  // completion in `reserveAttempt`. Default-off (`allowRepeatParticipants` absent /
  // false) keeps the exact existing gate — a strict no-op for every existing study.
  if (
    !study.allowRepeatParticipants &&
    (await store.hasCompletedStudy(input.participantId, input.studyId))
  ) {
    return { ok: false, reason: "already_completed" };
  }

  // QUALITY-AS-ELIGIBILITY WRITE GATE (epic #115). When a quality store is injected
  // AND the study carries a targeting spec, the participant must MEET its minimums to
  // mint an attempt — the fail-CLOSED enforcement that the (fail-open, display-only)
  // task-list filter is NOT. This closes the bypass where a participant POSTs a gated
  // studyId directly: eligibility is checked at the write, not just the feed. It is
  // NOT a payment authority (verifyCompletion stays the sole money gate); it only
  // refuses ISSUANCE. A study with no spec / empty minimums gates no one. The check
  // is fail-CLOSED on a quality-store ERROR (a participant whose eligibility cannot be
  // confirmed is refused) — the opposite of the routing aid, because here an
  // over-issue would actually mint a gated attempt rather than merely show a card.
  if (quality) {
    const eligible = await isEligibleForStudy(
      input.participantId,
      input.studyId,
      quality,
    );
    if (!eligible) return { ok: false, reason: "not_eligible" };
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

  // Use the token/expiry AND task URL the store actually persisted under its
  // reservation lock: on a concurrent same-participant race it may have returned
  // an EXISTING live attempt (reused) rather than the freshly-minted token, so
  // the launch URL must carry the persisted token — not `issued.token`, which
  // was never written. And `reserved.taskUrl` is read under the lock, so a
  // frozen-field edit racing this start can't produce a stale launch URL (the
  // pre-lock `study.taskUrl` could be stale).
  return {
    ok: true,
    attemptId: reserved.id,
    token: reserved.token,
    expiresAt: reserved.expiresAt,
    taskUrl: reserved.taskUrl,
    launchUrl: buildLaunchUrl(reserved.taskUrl, reserved.token, completeBaseUrl),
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
  /**
   * Variable-payout RANGE bounds, in paise — present ONLY for a choice-linked-payout
   * study (Beat the Clock, #129) whose realized ₹ varies with play. `rewardMinPaise`
   * is the GUARANTEED FLOOR (= `pricePaise`), `rewardMaxPaise` the reachable CAP,
   * read from the current spec's `payoutBounds`. Both `undefined` ⇒ a FLAT study
   * (base ± fixed bonus) — the card/wrapper render exactly as before (byte-identical).
   *
   * DISPLAY ONLY: these surface the range so a BTC task doesn't read as a flat low
   * gig. The server-side computed payout (#113) remains the sole authority; nothing
   * here implies a ₹ the server wouldn't pay (floor guaranteed, cap is the hard cap).
   */
  rewardMinPaise?: bigint;
  /** Variable-payout CAP in paise (see `rewardMinPaise`). Absent ⇒ flat study. */
  rewardMaxPaise?: bigint;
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

// ---------------------------------------------------------------------------
// Targeting-spec quality filter (issue #47, epic #48) — the §8 v0 task-listing
// gate. research/respondent-quality-scoring.md §8 v0 + §4 (targeting spec shape).
// ---------------------------------------------------------------------------

/**
 * The nEff floor for the §8 v0 task-listing filter: a required dimension must
 * carry AT LEAST this much effective sample size (alpha+beta−2 ≥ 3) before its
 * mean counts toward eligibility. Straight from §8 ("a simple `mean ≥ θ ∧
 * nEff ≥ 3` filter") — a participant with thinner evidence than this on a
 * required dimension is treated as not-yet-known on that axis, and so excluded.
 */
export const TARGETING_MIN_OBSERVATIONS = 3;

/**
 * The minimal quality-store seam this filter reads — the read half of
 * `QualityStore`. `listProfiles` gives the participant's per-dimension posterior
 * vector; `getLatestTargetingSpec` gives a study's demand spec. The task-list
 * route injects the real (or in-memory) `QualityStore`; tests fake just these two.
 */
export type TaskListQualityStore = Pick<
  QualityStore,
  "listProfiles" | "getLatestTargetingSpec"
>;

/**
 * Parse a study's untrusted jsonb `minimums` body into a typed
 * `Map<QualityDimension, θ>`. The targeting spec is operator/buyer-authored
 * (§4/§5 `study_targeting_specs.minimums`), so this is DEFENSIVE: it keeps ONLY
 * entries whose key is a real `QualityDimension` (present in `QUALITY_DIMENSIONS`)
 * AND whose value is a finite number; everything else — unknown keys, strings,
 * NaN/Infinity, nested objects — is silently dropped. A malformed spec therefore
 * degrades to a weaker-or-empty gate, never an exception in the task-list path.
 */
export function parseTargetingMinimums(
  raw: Record<string, unknown>,
): Map<QualityDimension, number> {
  const valid = new Set<string>(QUALITY_DIMENSIONS);
  const out = new Map<QualityDimension, number>();
  for (const [key, value] of Object.entries(raw)) {
    if (!valid.has(key)) continue;
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    out.set(key as QualityDimension, value);
  }
  return out;
}

/**
 * The §8 v0 eligibility test: does this participant meet a study's targeting
 * minimums? Deliberately SIMPLE (a hard AND-gate, NOT a score):
 *
 *   eligible ⟺ for EVERY (dimension d, threshold θ) in `minimums`,
 *              the participant has a profile for d with
 *              `nEff ≥ minObs` AND `mean ≥ θ`.
 *
 * - Empty / no minimums ⇒ TRUE (an un-spec'd study gates no one).
 * - A MISSING profile for a required dimension ⇒ FALSE (we don't know the axis).
 * - `nEff < minObs` for a required dimension ⇒ FALSE (too little evidence yet).
 *
 * THE DELIBERATE §8 TRADEOFF — fresh / low-evidence users are EXCLUDED from a
 * spec'd study: a participant with `nEff < 3` on a required dimension fails the
 * gate even if their (thin) mean clears θ. This is intentional in the founder's
 * doc. v1's matcher (§4) REPLACES this with a confidence-adjusted fit score plus
 * an exploration budget (`conf_adj = 0.75 + 0.25·confidence`, Thompson/UCB on
 * high-uncertainty users) so new respondents aren't crushed by uncertainty — but
 * that explore/exploit/quota machinery is explicitly OUT OF SCOPE for v0. v0 is
 * just the blunt gate; the doc chose this tradeoff knowingly.
 */
export function meetsTargetingMinimums(
  profiles: Map<QualityDimension, { mean: number; nEff: number }>,
  minimums: Map<QualityDimension, number>,
  minObs: number = TARGETING_MIN_OBSERVATIONS,
): boolean {
  for (const [dimension, theta] of minimums) {
    const profile = profiles.get(dimension);
    // Missing profile OR too-thin evidence ⇒ not eligible on this required dim.
    // Reject non-finite nEff/mean explicitly: a bare `<` lets NaN through (every
    // NaN comparison is false), and the profile columns are unconstrained
    // `double precision`, so a bad write must EXCLUDE (conservative), never pass.
    if (
      !profile ||
      !Number.isFinite(profile.nEff) ||
      profile.nEff < minObs ||
      !Number.isFinite(profile.mean) ||
      profile.mean < theta
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Available studies for the participant, OPTIONALLY filtered by each study's
 * targeting spec (issue #47, §8 v0).
 *
 * - NO `quality` arg ⇒ return `store.listAvailableStudies(participantId)`
 *   unchanged. Every existing caller / test is untouched (back-compatible).
 * - WITH `quality` ⇒ read the participant's profile vector ONCE, then for each
 *   candidate card read the study's latest targeting spec; keep the card only
 *   when `meetsTargetingMinimums` holds. Cards with no spec / no parsed minimums
 *   always pass.
 *
 * FAIL-OPEN (documented intent): the entire quality read is wrapped in a
 * try/catch — on ANY error (store hiccup, malformed row, …) we log and return
 * the UNFILTERED cards. Task-listing is a core UX path: a quality-store failure
 * must never blank a participant's home. This filter is a ROUTING aid, not a
 * security gate — `verifyCompletion` remains the sole payment/eligibility
 * authority, and over-showing a card here costs nothing (start/complete still
 * enforce their own gates). Better to show one extra study than an empty feed.
 */
export async function listAvailableTasks(
  participantId: string,
  store: TaskListStore,
  quality?: TaskListQualityStore,
): Promise<TaskCard[]> {
  const cards = await store.listAvailableStudies(participantId);
  if (!quality) return cards;

  try {
    // Read the participant's posterior vector ONCE and index it by dimension as
    // { mean, nEff } (nEff via the #44 effectiveSampleSize = alpha+beta−2).
    const profiles = await quality.listProfiles(participantId);
    const byDimension = new Map<
      QualityDimension,
      { mean: number; nEff: number }
    >();
    for (const p of profiles) {
      byDimension.set(p.dimension, {
        mean: p.mean,
        nEff: effectiveSampleSize(p.alpha, p.beta),
      });
    }

    const kept: TaskCard[] = [];
    for (const card of cards) {
      const spec = await quality.getLatestTargetingSpec(card.studyId);
      // No spec ⇒ no gate; the card passes unconditionally.
      if (!spec) {
        kept.push(card);
        continue;
      }
      const minimums = parseTargetingMinimums(spec.minimums);
      // Empty/parsed-away minimums ⇒ no gate (meetsTargetingMinimums returns true).
      if (meetsTargetingMinimums(byDimension, minimums)) {
        kept.push(card);
      }
    }
    return kept;
  } catch (err) {
    // FAIL-OPEN: a routing aid must never blank the home. Log + return unfiltered.
    console.error(
      "listAvailableTasks: quality filter failed, returning unfiltered cards",
      err,
    );
    return cards;
  }
}

/**
 * Is a participant ELIGIBLE to START a study, per its quality-as-eligibility spec
 * (epic #115)? The fail-CLOSED counterpart to the fail-open `listAvailableTasks`
 * filter, used as a WRITE gate in `startTask` so eligibility can't be bypassed by
 * POSTing the studyId directly.
 *
 *  - NO targeting spec / empty parsed minimums ⇒ TRUE (the study gates no one).
 *  - A spec with minimums ⇒ `meetsTargetingMinimums` over the participant's profile
 *    vector (`mean ≥ θ ∧ nEff ≥ 3` per required dim).
 *
 * FAIL-CLOSED on error (the opposite of the routing aid): if the quality store throws
 * while resolving the spec or the profiles, the participant is treated as NOT eligible
 * — a write that could not be confirmed safe is refused, never silently allowed. (For
 * the display filter, over-showing a card is harmless; here, over-issuing would mint a
 * gated attempt, so the safe default flips.)
 */
export async function isEligibleForStudy(
  participantId: string,
  studyId: string,
  quality: TaskListQualityStore,
): Promise<boolean> {
  try {
    const spec = await quality.getLatestTargetingSpec(studyId);
    // No spec ⇒ no gate; eligible unconditionally (don't even read profiles).
    if (!spec) return true;
    const minimums = parseTargetingMinimums(spec.minimums);
    // Empty/parsed-away minimums ⇒ no gate.
    if (minimums.size === 0) return true;

    const profiles = await quality.listProfiles(participantId);
    const byDimension = new Map<
      QualityDimension,
      { mean: number; nEff: number }
    >();
    for (const p of profiles) {
      byDimension.set(p.dimension, {
        mean: p.mean,
        nEff: effectiveSampleSize(p.alpha, p.beta),
      });
    }
    return meetsTargetingMinimums(byDimension, minimums);
  } catch (err) {
    // FAIL-CLOSED: an unconfirmable eligibility on a WRITE path refuses issuance.
    console.error(
      "isEligibleForStudy: quality check failed, refusing start (fail-closed)",
      err,
    );
    return false;
  }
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
