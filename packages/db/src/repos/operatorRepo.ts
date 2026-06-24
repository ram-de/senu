import { and, count, desc, eq, gt, inArray, sql } from "drizzle-orm";
import type { SenuDatabase } from "../client.js";
import {
  attempts,
  completions,
  fraudFlags,
  ledgerAccounts,
  ledgerBalances,
  notifications,
  payouts,
  qualityObservations,
  studies,
  studySpecs,
  studyTargetingSpecs,
} from "../schema.js";
import type {
  FraudKind,
  LedgerBook,
  PayoutLeg,
  PayoutState,
  StudyMode,
} from "@senu/core";
import { RESERVATION_GRACE_MS } from "@senu/core";

/**
 * Read-side repository for the internal operator console (build #5).
 *
 * Every method is a pure DB read EXCEPT `createStudy`, which the operator's
 * "New study" form calls. The console renders studies, payouts, completions,
 * the fraud/quality queue, and the money/ledger view from these; all money is
 * integer paise (A3) and surfaced unformatted so the UI applies the DESIGN.md
 * ink-vs-payout-green rule (§9) — this layer never decides colour.
 *
 * The aggregations (`getStudyStats`, `getMoneyView`) read the cached ledger
 * balances + grouped counts, never SUM-the-journal where a balance cache exists
 * (A4). Payout liability per study is summed from the payout rows (the per-study
 * slice the single ledger balance cache does not break down).
 */

// ---------------------------------------------------------------------------
// Value shapes (Drizzle-decoupled so the console doesn't import row types)
// ---------------------------------------------------------------------------

export interface StudyListRow {
  id: string;
  name: string;
  title: string;
  mode: StudyMode;
  taskUrl: string;
  pricePaise: bigint;
  /** Effort-bonus in paise (build #7); 0 ⇒ base-only study. */
  bonusPaise: bigint;
  /** Behavior export schema id (e.g. "split_the_loot.v1"); null = none bound, so
   * the senu.export.v1 envelope export refuses for this study. */
  behaviorSchemaId: string | null;
  armField: string | null;
  armValues: string[] | null;
  minTimeS: number;
  /** Budget cap: target verified completions (null = uncapped). */
  targetCompletions: number | null;
  hmacSecretRef: string;
  /** Operator lock: null = open; a timestamp = the moment it was locked. */
  lockedAt: Date | null;
  createdAt: Date;
}

export interface CreateStudyInput {
  name: string;
  title: string;
  mode: StudyMode;
  taskUrl: string;
  pricePaise: bigint;
  /** Effort-bonus in paise (build #7); 0 ⇒ base-only study. */
  bonusPaise: bigint;
  /** Behavior export schema id; null = no envelope export for this study. */
  behaviorSchemaId: string | null;
  armField: string | null;
  armValues: string[] | null;
  minTimeS: number;
  /** Budget cap: target verified completions (null = uncapped). */
  targetCompletions: number | null;
  hmacSecretRef: string;
}

// ---------------------------------------------------------------------------
// Study EDIT / DELETE (#68) — the lifecycle's edit + delete-if-empty legs,
// integrity-gated on whether ANY completion exists (pairs with the #66 lock).
// ---------------------------------------------------------------------------

/**
 * A study EDIT patch (#68). Every field is optional — an edit touches only the
 * keys present. The integrity gate (enforced SERVER-SIDE in `updateStudy`'s one
 * transaction, keyed on the live completion count) decides which keys are
 * allowed:
 *
 *  - 0 completions: every field below is editable.
 *  - ≥1 completion: only `name`/`title` (cosmetic) and a RAISE of
 *    `targetCompletions` are allowed; the FROZEN fields below would corrupt
 *    collected data or break the money/consent promise, so a change to any of
 *    them is REJECTED (`frozen_field`).
 *
 * There is no `description` column on `studies`, so the patch carries none.
 */
export interface UpdateStudyPatch {
  // Cosmetic — always editable.
  name?: string;
  title?: string;
  // RAISE-ONLY after ≥1 completion (may go null→N or up; never down, never
  // below the completed count). Freely settable at 0 completions.
  targetCompletions?: number | null;
  // FROZEN after ≥1 completion (a change is rejected). Editable at 0.
  mode?: StudyMode;
  taskUrl?: string;
  pricePaise?: bigint;
  bonusPaise?: bigint;
  armField?: string | null;
  armValues?: string[] | null;
  minTimeS?: number;
}

/** Why an `updateStudy` was rejected (a typed refusal, not a thrown error). */
export type UpdateStudyRefusal =
  /** A frozen field would change while ≥1 completion exists. */
  | "frozen_field"
  /** `targetCompletions` would drop below the current completed count (or be lowered). */
  | "cap_below_completed"
  /** The resulting study is an experiment without a valid arm contract
   *  (non-empty `armField` + ≥2 `armValues`) — `verifyCompletion` would reject
   *  every completion as `arm_invalid`. Mirrors the create-path requirement. */
  | "invalid_arms";

export type UpdateStudyResult =
  | { ok: true; study: StudyListRow }
  | { ok: false; reason: UpdateStudyRefusal };

/** Why a `deleteStudyIfEmpty` was refused. */
export type DeleteStudyRefusal = "has_completions";

export type DeleteStudyResult =
  | { ok: true }
  | { ok: false; reason: DeleteStudyRefusal };

/**
 * The frozen study fields (#68): a change to any of these after ≥1 completion is
 * rejected. They are exactly the fields that define collected data semantics
 * (mode/arm contract, min-time gate) or a money/consent promise made to paid
 * participants (price/bonus/task URL).
 */
export const FROZEN_STUDY_FIELDS = [
  "mode",
  "taskUrl",
  "pricePaise",
  "bonusPaise",
  "armField",
  "armValues",
  "minTimeS",
] as const;

/** Per-state payout counts + summed amount for a scope (study or overall). */
export interface PayoutsByState {
  state: PayoutState;
  count: number;
  amountPaise: bigint;
}

export interface StudyStats {
  completions: number;
  /**
   * Live-issued attempts: `issued` + unexpired. These hold a reserved budget
   * slot (build: study budget cap) — counted toward "filled" so the console
   * shows the same fill the cap enforces.
   */
  liveIssued: number;
  /** completed + live-issued — the budget slots taken (the cap's numerator). */
  filled: number;
  /** The study's budget cap, or null when uncapped. */
  targetCompletions: number | null;
  /** True when `filled >= targetCompletions` (only meaningful when capped). */
  full: boolean;
  payoutsByState: PayoutsByState[];
  /** Σ of all completion costs recognized for this study (paise). */
  totalCostPaise: bigint;
  /** Σ of payout amounts that have actually settled (`paid`) for this study. */
  totalPaidPaise: bigint;
  /**
   * Outstanding liability = payouts owed but not settled — `created` +
   * `processing` + `failed` + `reversed`. The `failed`/`reversed` slice is the
   * build-#4 money that needs manual resolution.
   */
  outstandingLiabilityPaise: bigint;
}

export interface PayoutRow {
  id: string;
  studyId: string;
  studyName: string;
  participantId: string;
  amountPaise: bigint;
  state: PayoutState;
  /** Build #7: `base` (auto-released price) or `bonus` (gated effort-bonus). */
  leg: PayoutLeg;
  utr: string | null;
  providerRef: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CompletionRow {
  id: string;
  studyId: string;
  studyName: string;
  attemptToken: string;
  arm: string | null;
  durationS: number;
  attentionPass: boolean;
  verifiedAt: Date;
  /** The BASE payout state + amount (the auto-released completion price). */
  payoutState: PayoutState | null;
  amountPaise: bigint | null;
  /**
   * The EFFORT-BONUS leg (build #7), or null when the study has no bonus. The
   * operator panel renders held/review bonuses in ink/amber and only ever turns
   * a bonus payout-green once it actually settles (`paid`, §9).
   */
  bonusState: PayoutState | null;
  bonusPaise: bigint | null;
}

export interface FraudFlagRow {
  id: string;
  kind: FraudKind;
  createdAt: Date;
  attemptId: string;
  attemptToken: string;
  studyId: string;
  studyName: string;
}

/** A withheld (`held`) effort-bonus needing operator action (build #7). */
export interface WithheldBonusRow {
  payoutId: string;
  completionId: string;
  studyId: string;
  studyName: string;
  attemptToken: string;
  participantId: string;
  /** The withheld bonus amount in paise — INK/AMBER, never payout-green (§9). */
  bonusPaise: bigint;
  /** The base leg's state, so the panel shows "base paid · bonus held". */
  baseState: PayoutState | null;
  basePaise: bigint | null;
  verifiedAt: Date;
}

export interface LedgerBookBalance {
  book: LedgerBook;
  accountId: string;
  name: string;
  amountPaise: bigint;
}

export interface MoneyView {
  /** Cached ledger balances per account, grouped by book (cost/payout/cash). */
  balances: LedgerBookBalance[];
  /** Summed cached balance per book. */
  byBook: Record<LedgerBook, bigint>;
  /** Per-study cost / paid / outstanding breakdown (the cost breakdown). */
  perStudy: Array<{
    studyId: string;
    studyName: string;
    completions: number;
    totalCostPaise: bigint;
    totalPaidPaise: bigint;
    outstandingLiabilityPaise: bigint;
  }>;
}

export interface OperatorRepo {
  listStudies(): Promise<StudyListRow[]>;
  getStudy(studyId: string): Promise<StudyListRow | null>;
  createStudy(input: CreateStudyInput): Promise<StudyListRow>;
  getStudyStats(studyId: string): Promise<StudyStats>;
  listPayouts(opts?: {
    states?: PayoutState[];
    limit?: number;
  }): Promise<PayoutRow[]>;
  listRecentCompletions(limit?: number): Promise<CompletionRow[]>;
  listFraudFlags(limit?: number): Promise<FraudFlagRow[]>;
  /** Withheld (`held`) effort-bonuses awaiting operator action (build #7). */
  listWithheldBonuses(limit?: number): Promise<WithheldBonusRow[]>;
  /**
   * Operator "close to new participants" toggle (reversible). `locked=true` stamps
   * `locked_at` = now; `locked=false` clears it back to NULL. Returns the updated
   * study row, or null if no study matches. Touches ONLY `locked_at` — never the
   * completion/payout/quality data.
   */
  setStudyLocked(studyId: string, locked: boolean): Promise<StudyListRow | null>;
  /**
   * Edit a study (#68), integrity-gated in ONE transaction. Reads the study +
   * its completion count under the txn; if the study is gone → null. With 0
   * completions every field is editable; with ≥1 a change to a FROZEN field is
   * rejected (`frozen_field`) and `targetCompletions` is RAISE-ONLY (a decrease,
   * or a value below the completed count, is `cap_below_completed`). Applies only
   * the keys present in `patch`. Never touches completion/payout/quality rows.
   */
  updateStudy(
    studyId: string,
    patch: UpdateStudyPatch,
  ): Promise<UpdateStudyResult | null>;
  /**
   * Delete a study ONLY when it has zero completions (#68), in one transaction.
   * A 0-completion study has no completions/payouts but MAY have live-issued
   * attempts, queued notifications, and a targeting spec — those child rows are
   * cleaned within the same txn so the FK delete can proceed. With ≥1 completion
   * the delete is refused (`has_completions`): real data + payout liabilities
   * exist. Returns null if the study is already gone.
   */
  deleteStudyIfEmpty(studyId: string): Promise<DeleteStudyResult | null>;
  getMoneyView(): Promise<MoneyView>;
}

// ---------------------------------------------------------------------------
// Integrity gate (#68) — a PURE function so it is unit-testable with no DB and
// shared identically by the Drizzle repo and the in-memory test fake.
// ---------------------------------------------------------------------------

/** The subset of a study the gate needs to validate a patch against. */
export interface StudyGateSnapshot {
  mode: StudyMode;
  taskUrl: string;
  pricePaise: bigint;
  bonusPaise: bigint;
  armField: string | null;
  armValues: string[] | null;
  minTimeS: number;
  targetCompletions: number | null;
}

/** The drizzle/in-memory column update set a validated patch resolves to. */
export interface StudyUpdateSet {
  name?: string;
  title?: string;
  targetCompletions?: number | null;
  mode?: StudyMode;
  taskUrl?: string;
  pricePaise?: bigint;
  bonusPaise?: bigint;
  armField?: string | null;
  armValues?: string[] | null;
  minTimeS?: number;
}

/** True when `a` and `b` are the same string[] | null (order-sensitive). */
function sameArmValues(
  a: string[] | null | undefined,
  b: string[] | null,
): boolean {
  if (a === undefined) return true; // not part of the patch
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Validate an edit patch against the current study + its completion count and
 * resolve the columns to write (#68). PURE — no IO. Returns a typed refusal or
 * the update set. With `completedCount === 0` every present key is applied
 * verbatim. With `completedCount >= 1`:
 *  - any FROZEN field whose value actually CHANGES → `frozen_field` (a no-op
 *    re-send of the same value is allowed, never a spurious rejection);
 *  - `targetCompletions` is RAISE-ONLY: it may go null→N or increase, but never
 *    decrease, never go null when it was set, and never below `completedCount`
 *    → otherwise `cap_below_completed`;
 *  - `name`/`title` are always free.
 */
export function resolveStudyUpdate(
  current: StudyGateSnapshot,
  patch: UpdateStudyPatch,
  completedCount: number,
  /**
   * Count of attempts that could STILL land a completion (status `issued`, not
   * past `expires_at`). A completion read this study's terms (price/min-time/
   * arm) at verify time and writes the completion + flips the attempt in ONE
   * txn (completionRepo), so during that window the attempt is `issued` with no
   * visible completion. Freezing on it too closes the edit↔completion race
   * without locking the money path. Defaults to 0 (no in-flight attempts).
   */
  liveAttempts = 0,
): { ok: true; set: StudyUpdateSet } | { ok: false; reason: UpdateStudyRefusal } {
  const set: StudyUpdateSet = {};
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.title !== undefined) set.title = patch.title;

  // Collected data drives the CAP rule; data OR an in-flight attempt drives the
  // FROZEN-FIELD rule (a live attempt can still produce a completion under the
  // current terms the instant after this edit commits).
  const hasData = completedCount >= 1;
  const frozenLocked = hasData || liveAttempts > 0;

  if (frozenLocked) {
    // FROZEN fields: a real CHANGE is rejected; an idempotent same-value resend
    // is silently dropped (not written, not rejected).
    if (patch.mode !== undefined && patch.mode !== current.mode)
      return { ok: false, reason: "frozen_field" };
    if (patch.taskUrl !== undefined && patch.taskUrl !== current.taskUrl)
      return { ok: false, reason: "frozen_field" };
    if (patch.pricePaise !== undefined && patch.pricePaise !== current.pricePaise)
      return { ok: false, reason: "frozen_field" };
    if (patch.bonusPaise !== undefined && patch.bonusPaise !== current.bonusPaise)
      return { ok: false, reason: "frozen_field" };
    if (patch.armField !== undefined && patch.armField !== current.armField)
      return { ok: false, reason: "frozen_field" };
    if (!sameArmValues(patch.armValues, current.armValues))
      return { ok: false, reason: "frozen_field" };
    if (patch.minTimeS !== undefined && patch.minTimeS !== current.minTimeS)
      return { ok: false, reason: "frozen_field" };
  } else {
    // No data and nothing in flight: frozen fields are fully editable.
    if (patch.mode !== undefined) set.mode = patch.mode;
    if (patch.taskUrl !== undefined) set.taskUrl = patch.taskUrl;
    if (patch.pricePaise !== undefined) set.pricePaise = patch.pricePaise;
    if (patch.bonusPaise !== undefined) set.bonusPaise = patch.bonusPaise;
    if (patch.armField !== undefined) set.armField = patch.armField;
    if (patch.armValues !== undefined) set.armValues = patch.armValues;
    if (patch.minTimeS !== undefined) set.minTimeS = patch.minTimeS;

    // Mode↔arm integrity (create-path parity): an experiment needs a non-empty
    // `armField` and ≥2 `armValues`, or `verifyCompletion` rejects every
    // completion as `arm_invalid`. This branch can change mode/arms, so validate
    // the RESULTING study, not just the patch.
    const effMode = patch.mode !== undefined ? patch.mode : current.mode;
    const effArmField =
      patch.armField !== undefined ? patch.armField : current.armField;
    const effArmValues =
      patch.armValues !== undefined ? patch.armValues : current.armValues;
    if (
      effMode === "experiment" &&
      (!effArmField || !effArmValues || effArmValues.length < 2)
    ) {
      return { ok: false, reason: "invalid_arms" };
    }
  }

  // targetCompletions cap: a budget target. Both COMPLETED completions and
  // in-flight LIVE reservations consume budget — reserveAttempt fills a study
  // when `completed + live-issued >= target` — so the floor for any numeric cap
  // is their SUM. A cap can never be set below those committed slots; once real
  // data exists it is also raise-only and cannot be cleared.
  if (patch.targetCompletions !== undefined) {
    const next = patch.targetCompletions;
    const prev = current.targetCompletions;
    const committed = completedCount + liveAttempts;
    if (next === null) {
      // Clearing → uncapped. Refused once real data exists (don't silently
      // un-cap a study mid-collection); a 0-completion uncap is allowed
      // (uncapped can't be "exceeded"). A null→null is a true no-op.
      if (hasData && prev !== null)
        return { ok: false, reason: "cap_below_completed" };
      if (prev !== null) set.targetCompletions = null; // persist the un-cap
    } else {
      // Never below slots already committed (collected + in-flight reservations).
      if (next < committed)
        return { ok: false, reason: "cap_below_completed" };
      // Once data exists, also never a DECREASE from a previously-set cap.
      if (hasData && prev !== null && next < prev)
        return { ok: false, reason: "cap_below_completed" };
      set.targetCompletions = next;
    }
  }

  return { ok: true, set };
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** A payout is "settled" only in `paid`; everything else is still owed. */
const SETTLED: PayoutState = "paid";
/**
 * A `held` effort-bonus (build #7) has NO ledger backing — its cost+liability is
 * recognized only when an operator approves it. It is therefore excluded from
 * recognized-cost / outstanding-liability money totals (it still shows in the
 * per-state breakdown for visibility).
 */
const HELD: PayoutState = "held";
/** The terminal-but-unsettled states that need manual operator resolution. */
export const UNRESOLVED_PAYOUT_STATES: readonly PayoutState[] = [
  "failed",
  "reversed",
] as const;

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

export function createOperatorRepo(db: SenuDatabase): OperatorRepo {
  function toStudyRow(r: typeof studies.$inferSelect): StudyListRow {
    return {
      id: r.id,
      name: r.name,
      title: r.title,
      mode: r.mode,
      taskUrl: r.taskUrl,
      pricePaise: r.pricePaise,
      bonusPaise: r.bonusPaise,
      behaviorSchemaId: r.behaviorSchemaId,
      armField: r.armField,
      armValues: r.armValues,
      minTimeS: r.minTimeS,
      targetCompletions: r.targetCompletions,
      hmacSecretRef: r.hmacSecretRef,
      lockedAt: r.lockedAt,
      createdAt: r.createdAt,
    };
  }

  /** Group payout rows for a study into per-state {count, Σamount}. */
  async function payoutsByStateFor(studyId: string): Promise<PayoutsByState[]> {
    const rows = await db
      .select({
        state: payouts.state,
        count: count(),
        amountPaise: sql<string>`coalesce(sum(${payouts.amountPaise}), 0)`,
      })
      .from(payouts)
      .innerJoin(completions, eq(payouts.completionId, completions.id))
      .where(eq(completions.studyId, studyId))
      .groupBy(payouts.state);
    return rows.map((r) => ({
      state: r.state as PayoutState,
      count: Number(r.count),
      amountPaise: BigInt(r.amountPaise),
    }));
  }

  return {
    async listStudies() {
      const rows = await db
        .select()
        .from(studies)
        .orderBy(desc(studies.createdAt));
      return rows.map(toStudyRow);
    },

    async getStudy(studyId) {
      const [row] = await db
        .select()
        .from(studies)
        .where(eq(studies.id, studyId));
      return row ? toStudyRow(row) : null;
    },

    async createStudy(input) {
      const [row] = await db
        .insert(studies)
        .values({
          name: input.name,
          title: input.title,
          mode: input.mode,
          taskUrl: input.taskUrl,
          pricePaise: input.pricePaise,
          bonusPaise: input.bonusPaise,
          behaviorSchemaId: input.behaviorSchemaId,
          armField: input.armField,
          armValues: input.armValues,
          minTimeS: input.minTimeS,
          targetCompletions: input.targetCompletions,
          hmacSecretRef: input.hmacSecretRef,
        })
        .returning();
      if (!row) throw new Error("failed to insert study");
      return toStudyRow(row);
    },

    async setStudyLocked(studyId, locked) {
      const [row] = await db
        .update(studies)
        .set({ lockedAt: locked ? new Date() : null })
        .where(eq(studies.id, studyId))
        .returning();
      return row ? toStudyRow(row) : null;
    },

    async updateStudy(studyId, patch): Promise<UpdateStudyResult | null> {
      return db.transaction(async (tx) => {
        // Read the study + its completion count UNDER the txn (so the gate sees a
        // consistent count) — a concurrent verifyCompletion serializes here. The
        // row is locked FOR UPDATE so the count read + the update are atomic.
        const [row] = await tx
          .select()
          .from(studies)
          .where(eq(studies.id, studyId))
          .for("update");
        if (!row) return null;

        // Count completions AND live-issued attempts in ONE statement so they
        // share a single READ COMMITTED snapshot. A completion commit flips its
        // attempt `issued`→`completed` AND inserts the completion in one txn; with
        // two SEPARATE count statements a commit landing BETWEEN them could be
        // read as completed=0 (pre-commit) yet issued=0 (post-flip), letting a
        // frozen-field edit slip through at the exact instant the first
        // completion lands (codex P1). A single snapshot makes that commit wholly
        // before this read (→ counted as data) or wholly after (→ counted as a
        // live attempt) — the gate freezes the per-completion fields either way.
        //
        // Live-issued = `issued` within the SAME grace window the cap counter
        // uses: a webhook can pass verifyCompletion just before expiry and commit
        // just after, so we count up to `RESERVATION_GRACE_MS` past expiry,
        // matching reserveAttempt's live-issued definition.
        const graceCutoff = new Date(Date.now() - RESERVATION_GRACE_MS);
        const [
          { completedCount, liveAttempts } = {
            completedCount: 0,
            liveAttempts: 0,
          },
        ] = await tx
          .select({
            completedCount: sql<number>`(select count(*)::int from ${completions} where ${completions.studyId} = ${studyId})`,
            liveAttempts: sql<number>`(select count(*)::int from ${attempts} where ${attempts.studyId} = ${studyId} and ${attempts.status} = 'issued' and ${attempts.expiresAt} > ${graceCutoff})`,
          })
          .from(studies)
          .where(eq(studies.id, studyId));

        const resolved = resolveStudyUpdate(
          row,
          patch,
          Number(completedCount),
          Number(liveAttempts),
        );
        if (!resolved.ok) return { ok: false, reason: resolved.reason };

        // Nothing to write (empty patch / all no-ops): return the current row.
        if (Object.keys(resolved.set).length === 0) {
          return { ok: true, study: toStudyRow(row) };
        }

        const [updated] = await tx
          .update(studies)
          .set(resolved.set)
          .where(eq(studies.id, studyId))
          .returning();
        if (!updated) return null;
        return { ok: true, study: toStudyRow(updated) };
      });
    },

    async deleteStudyIfEmpty(studyId): Promise<DeleteStudyResult | null> {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select({ id: studies.id })
          .from(studies)
          .where(eq(studies.id, studyId))
          .for("update");
        if (!row) return null;

        const [{ value: completedCount } = { value: 0 }] = await tx
          .select({ value: count() })
          .from(completions)
          .where(eq(completions.studyId, studyId));
        if (Number(completedCount) > 0) {
          // Real data + payout liabilities exist — never delete.
          return { ok: false, reason: "has_completions" };
        }

        // A 0-completion study has NO completions (hence no payouts and no
        // completion-derived quality observations), but it MAY still hold:
        //   - live-issued / expired `attempts` (a slot was reserved, never finished),
        //   - queued `notifications` (the build-#8 "new study" alert outbox),
        //   - a `study_targeting_specs` row,
        //   - a `study_specs` row + a `studies.current_spec_id` pointer (a Study
        //     Studio launch, build 5/5), and
        //   - onboarding-seed `quality_observations` whose study_id happens to be
        //     set (defensive; seeds normally carry a null study_id).
        // All of those FK-reference studies.id, so clear them in dependency order
        // BEFORE the study delete. None of these carry money: a 0-completion study
        // posted no cost/payout txns, so nothing in the ledger references it.
        //
        // Study Studio (build 5/5): break the CIRCULAR FK first. `studies.current_spec_id`
        // → study_specs and `study_specs.study_id` → studies. NULL the pointer, then
        // delete the spec rows; only then can the `studies` row delete (else the
        // study_specs→studies FK blocks it with a 500 for a launched study).
        await tx
          .update(studies)
          .set({ currentSpecId: null })
          .where(eq(studies.id, studyId));
        await tx.delete(studySpecs).where(eq(studySpecs.studyId, studyId));
        await tx
          .delete(notifications)
          .where(eq(notifications.studyId, studyId));
        await tx
          .delete(studyTargetingSpecs)
          .where(eq(studyTargetingSpecs.studyId, studyId));
        await tx
          .update(qualityObservations)
          .set({ studyId: null })
          .where(eq(qualityObservations.studyId, studyId));
        // `fraud_flags.attempt_id` → attempts.id has NO cascade, and a
        // 0-completion study CAN own fraud flags: a FAILED completion check
        // writes a flag against the attempt without ever creating a completion.
        // Clear those first, or the FK blocks the attempts delete (a 500).
        const studyAttemptIds = (
          await tx
            .select({ id: attempts.id })
            .from(attempts)
            .where(eq(attempts.studyId, studyId))
        ).map((a) => a.id);
        if (studyAttemptIds.length > 0) {
          await tx
            .delete(fraudFlags)
            .where(inArray(fraudFlags.attemptId, studyAttemptIds));
        }
        await tx.delete(attempts).where(eq(attempts.studyId, studyId));
        await tx.delete(studies).where(eq(studies.id, studyId));
        return { ok: true };
      });
    },

    async getStudyStats(studyId) {
      const [{ value: completionCount } = { value: 0 }] = await db
        .select({ value: count() })
        .from(completions)
        .where(eq(completions.studyId, studyId));

      // The study's budget cap + a live-issued count (issued + unexpired) so the
      // console shows the same "filled" the cap enforces (build: study budget cap).
      const [studyRow] = await db
        .select({ targetCompletions: studies.targetCompletions })
        .from(studies)
        .where(eq(studies.id, studyId));
      const targetCompletions = studyRow?.targetCompletions ?? null;

      const [{ value: liveIssued } = { value: 0 }] = await db
        .select({ value: count() })
        .from(attempts)
        .where(
          and(
            eq(attempts.studyId, studyId),
            eq(attempts.status, "issued"),
            gt(attempts.expiresAt, new Date()),
          ),
        );

      const filled = Number(completionCount) + Number(liveIssued);
      const full =
        targetCompletions !== null && filled >= targetCompletions;

      const byState = await payoutsByStateFor(studyId);

      let totalPaid = 0n;
      let outstanding = 0n;
      for (const s of byState) {
        // A `held` bonus (build #7) has NO ledger backing — its cost+liability
        // is recognized only on operator approval. So it is neither paid nor an
        // outstanding liability; it is excluded from the money totals (it still
        // appears in `payoutsByState` for visibility).
        if (s.state === HELD) continue;
        if (s.state === SETTLED) totalPaid += s.amountPaise;
        else outstanding += s.amountPaise;
      }

      // Cost = Σ payout amounts ever RECOGNIZED. Every state except `held` posted
      // a cost txn that credited the payout liability; `held` recognized nothing,
      // so it is excluded from recognized cost.
      const totalCost = byState.reduce(
        (acc, s) => (s.state === HELD ? acc : acc + s.amountPaise),
        0n,
      );

      return {
        completions: Number(completionCount),
        liveIssued: Number(liveIssued),
        filled,
        targetCompletions,
        full,
        payoutsByState: byState,
        totalCostPaise: totalCost,
        totalPaidPaise: totalPaid,
        outstandingLiabilityPaise: outstanding,
      };
    },

    async listPayouts(opts = {}) {
      const { states, limit = 200 } = opts;
      const rows = await db
        .select({
          id: payouts.id,
          participantId: payouts.participantId,
          amountPaise: payouts.amountPaise,
          state: payouts.state,
          leg: payouts.leg,
          utr: payouts.utr,
          providerRef: payouts.providerRef,
          createdAt: payouts.createdAt,
          updatedAt: payouts.updatedAt,
          studyId: completions.studyId,
          studyName: studies.name,
        })
        .from(payouts)
        .innerJoin(completions, eq(payouts.completionId, completions.id))
        .innerJoin(studies, eq(completions.studyId, studies.id))
        .where(
          states && states.length
            ? inArray(payouts.state, states)
            : sql`true`,
        )
        .orderBy(desc(payouts.updatedAt))
        .limit(limit);
      return rows.map((r) => ({
        id: r.id,
        studyId: r.studyId,
        studyName: r.studyName,
        participantId: r.participantId,
        amountPaise: r.amountPaise,
        state: r.state as PayoutState,
        leg: r.leg as PayoutLeg,
        utr: r.utr,
        providerRef: r.providerRef,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));
    },

    async listRecentCompletions(limit = 100) {
      // BASE leg scoped to `leg='base'` (build #7) so the two legs don't double
      // the row; the bonus leg is looked up separately and merged in.
      const rows = await db
        .select({
          id: completions.id,
          studyId: completions.studyId,
          studyName: studies.name,
          attemptToken: completions.token,
          arm: completions.arm,
          durationS: completions.durationS,
          attentionPass: completions.attentionPass,
          verifiedAt: completions.verifiedAt,
          payoutState: payouts.state,
          amountPaise: payouts.amountPaise,
        })
        .from(completions)
        .innerJoin(studies, eq(completions.studyId, studies.id))
        .leftJoin(
          payouts,
          and(
            eq(payouts.completionId, completions.id),
            eq(payouts.leg, "base"),
          ),
        )
        .orderBy(desc(completions.verifiedAt))
        .limit(limit);

      const bonusRows = await db
        .select({
          completionId: payouts.completionId,
          state: payouts.state,
          amountPaise: payouts.amountPaise,
        })
        .from(payouts)
        .where(eq(payouts.leg, "bonus"));
      const bonusByCompletion = new Map(
        bonusRows.map((b) => [
          b.completionId,
          { state: b.state as PayoutState, amountPaise: b.amountPaise },
        ]),
      );

      return rows.map((r) => {
        const bonus = bonusByCompletion.get(r.id);
        return {
          id: r.id,
          studyId: r.studyId,
          studyName: r.studyName,
          attemptToken: r.attemptToken,
          arm: r.arm,
          durationS: r.durationS,
          attentionPass: r.attentionPass,
          verifiedAt: r.verifiedAt,
          payoutState: (r.payoutState as PayoutState | null) ?? null,
          amountPaise: r.amountPaise ?? null,
          bonusState: bonus?.state ?? null,
          bonusPaise: bonus?.amountPaise ?? null,
        };
      });
    },

    async listWithheldBonuses(limit = 200) {
      const heldRows = await db
        .select({
          payoutId: payouts.id,
          completionId: payouts.completionId,
          participantId: payouts.participantId,
          bonusPaise: payouts.amountPaise,
          studyId: completions.studyId,
          studyName: studies.name,
          attemptToken: completions.token,
          verifiedAt: completions.verifiedAt,
        })
        .from(payouts)
        .innerJoin(completions, eq(payouts.completionId, completions.id))
        .innerJoin(studies, eq(completions.studyId, studies.id))
        .where(and(eq(payouts.leg, "bonus"), eq(payouts.state, "held")))
        .orderBy(desc(completions.verifiedAt))
        .limit(limit);

      // The base leg's state per completion (so the panel reads "base · bonus").
      const baseRows = await db
        .select({
          completionId: payouts.completionId,
          state: payouts.state,
          amountPaise: payouts.amountPaise,
        })
        .from(payouts)
        .where(eq(payouts.leg, "base"));
      const baseByCompletion = new Map(
        baseRows.map((b) => [
          b.completionId,
          { state: b.state as PayoutState, amountPaise: b.amountPaise },
        ]),
      );

      return heldRows.map((r) => {
        const base = baseByCompletion.get(r.completionId);
        return {
          payoutId: r.payoutId,
          completionId: r.completionId,
          studyId: r.studyId,
          studyName: r.studyName,
          attemptToken: r.attemptToken,
          participantId: r.participantId,
          bonusPaise: r.bonusPaise,
          baseState: base?.state ?? null,
          basePaise: base?.amountPaise ?? null,
          verifiedAt: r.verifiedAt,
        };
      });
    },

    async listFraudFlags(limit = 200) {
      const rows = await db
        .select({
          id: fraudFlags.id,
          kind: fraudFlags.kind,
          createdAt: fraudFlags.createdAt,
          attemptId: fraudFlags.attemptId,
          attemptToken: attempts.token,
          studyId: attempts.studyId,
          studyName: studies.name,
        })
        .from(fraudFlags)
        .innerJoin(attempts, eq(fraudFlags.attemptId, attempts.id))
        .innerJoin(studies, eq(attempts.studyId, studies.id))
        .orderBy(desc(fraudFlags.createdAt))
        .limit(limit);
      return rows.map((r) => ({
        id: r.id,
        kind: r.kind as FraudKind,
        createdAt: r.createdAt,
        attemptId: r.attemptId,
        attemptToken: r.attemptToken,
        studyId: r.studyId,
        studyName: r.studyName,
      }));
    },

    async getMoneyView() {
      // Cached ledger balances joined to their account (book + name). Reads the
      // balance cache, never SUM-the-journal (A4).
      const balanceRows = await db
        .select({
          book: ledgerAccounts.book,
          accountId: ledgerAccounts.id,
          name: ledgerAccounts.name,
          amountPaise: ledgerBalances.amountPaise,
        })
        .from(ledgerAccounts)
        .leftJoin(
          ledgerBalances,
          eq(ledgerBalances.accountId, ledgerAccounts.id),
        )
        .orderBy(ledgerAccounts.book, ledgerAccounts.name);

      const balances: LedgerBookBalance[] = balanceRows.map((r) => ({
        book: r.book as LedgerBook,
        accountId: r.accountId,
        name: r.name,
        amountPaise: r.amountPaise ?? 0n,
      }));

      const byBook: Record<LedgerBook, bigint> = {
        cost: 0n,
        payout: 0n,
        cash: 0n,
      };
      for (const b of balances) byBook[b.book] += b.amountPaise;

      // Per-study cost breakdown: completion count + cost/paid/outstanding from
      // payouts grouped by study + state in one pass.
      const studyRows = await db
        .select({ id: studies.id, name: studies.name })
        .from(studies)
        .orderBy(desc(studies.createdAt));

      const grouped = await db
        .select({
          studyId: completions.studyId,
          state: payouts.state,
          count: count(),
          amountPaise: sql<string>`coalesce(sum(${payouts.amountPaise}), 0)`,
        })
        .from(payouts)
        .innerJoin(completions, eq(payouts.completionId, completions.id))
        .groupBy(completions.studyId, payouts.state);

      const completionCounts = await db
        .select({ studyId: completions.studyId, count: count() })
        .from(completions)
        .groupBy(completions.studyId);
      const completionsByStudy = new Map<string, number>(
        completionCounts.map((r) => [r.studyId, Number(r.count)]),
      );

      const perStudy = studyRows.map((s) => {
        let totalCost = 0n;
        let totalPaid = 0n;
        let outstanding = 0n;
        for (const g of grouped) {
          if (g.studyId !== s.id) continue;
          // Exclude `held` bonuses — no ledger backing (build #7).
          if ((g.state as PayoutState) === HELD) continue;
          const amt = BigInt(g.amountPaise);
          totalCost += amt;
          if ((g.state as PayoutState) === SETTLED) totalPaid += amt;
          else outstanding += amt;
        }
        return {
          studyId: s.id,
          studyName: s.name,
          completions: completionsByStudy.get(s.id) ?? 0,
          totalCostPaise: totalCost,
          totalPaidPaise: totalPaid,
          outstandingLiabilityPaise: outstanding,
        };
      });

      return { balances, byBook, perStudy };
    },
  };
}
