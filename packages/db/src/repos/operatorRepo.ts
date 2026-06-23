import { and, count, desc, eq, gt, inArray, sql } from "drizzle-orm";
import type { SenuDatabase } from "../client.js";
import {
  attempts,
  completions,
  fraudFlags,
  ledgerAccounts,
  ledgerBalances,
  payouts,
  studies,
} from "../schema.js";
import type {
  FraudKind,
  LedgerBook,
  PayoutLeg,
  PayoutState,
  StudyMode,
} from "@senu/core";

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
  armField: string | null;
  armValues: string[] | null;
  minTimeS: number;
  /** Budget cap: target verified completions (null = uncapped). */
  targetCompletions: number | null;
  hmacSecretRef: string;
}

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
  getMoneyView(): Promise<MoneyView>;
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
