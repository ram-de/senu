import type {
  CompletionRow,
  CreateStudyInput,
  DeleteStudyResult,
  FraudFlagRow,
  LedgerBookBalance,
  MoneyView,
  OperatorRepo,
  PayoutRow,
  PayoutsByState,
  StudyListRow,
  StudyStats,
  UpdateStudyPatch,
  UpdateStudyResult,
  WithheldBonusRow,
} from "@senu/db";
import { resolveStudyUpdate } from "@senu/db";
import type { FraudKind, LedgerBook, PayoutLeg, PayoutState } from "@senu/core";

/**
 * In-memory OperatorRepo (build #5 tests). Implements the SAME aggregation rules
 * as the Drizzle repo (`getStudyStats`, `getMoneyView`) over plain arrays, so
 * the page/handler contract is testable with no DB or network. The aggregation
 * arithmetic mirrors operatorRepo.ts: cost = Σ all payout amounts; paid = Σ
 * `paid`; outstanding = Σ everything-but-paid.
 */

export interface FakeStudy extends StudyListRow {}
export interface FakeCompletion {
  id: string;
  studyId: string;
  token: string;
  arm: string | null;
  durationS: number;
  attentionPass: boolean;
  verifiedAt: Date;
}
/** A live-issued attempt holding a reserved budget slot (build: study cap). */
export interface FakeLiveAttempt {
  id: string;
  studyId: string;
}
export interface FakePayout {
  id: string;
  completionId: string;
  participantId: string;
  amountPaise: bigint;
  state: PayoutState;
  /** Build #7: `base` (auto-released price) or `bonus` (gated). Default base. */
  leg?: PayoutLeg;
  utr: string | null;
  providerRef: string | null;
  createdAt: Date;
  updatedAt: Date;
}
export interface FakeFraud {
  id: string;
  attemptId: string;
  attemptToken: string;
  studyId: string;
  kind: FraudKind;
  createdAt: Date;
}
export interface FakeAccount {
  book: LedgerBook;
  accountId: string;
  name: string;
  amountPaise: bigint;
}

export interface FakeState {
  studies: FakeStudy[];
  completions: FakeCompletion[];
  liveAttempts: FakeLiveAttempt[];
  payouts: FakePayout[];
  fraud: FakeFraud[];
  accounts: FakeAccount[];
  seq: number;
}

export function emptyState(): FakeState {
  return {
    studies: [],
    completions: [],
    liveAttempts: [],
    payouts: [],
    fraud: [],
    accounts: [],
    seq: 0,
  };
}

export function createFakeOperatorRepo(state: FakeState): OperatorRepo {
  const studyName = (id: string) =>
    state.studies.find((s) => s.id === id)?.name ?? "?";

  function payoutsForStudy(studyId: string): FakePayout[] {
    const cIds = new Set(
      state.completions.filter((c) => c.studyId === studyId).map((c) => c.id),
    );
    return state.payouts.filter((p) => cIds.has(p.completionId));
  }

  function byState(payouts: FakePayout[]): PayoutsByState[] {
    const m = new Map<PayoutState, { count: number; amount: bigint }>();
    for (const p of payouts) {
      const e = m.get(p.state) ?? { count: 0, amount: 0n };
      e.count += 1;
      e.amount += p.amountPaise;
      m.set(p.state, e);
    }
    return [...m.entries()].map(([s, e]) => ({
      state: s,
      count: e.count,
      amountPaise: e.amount,
    }));
  }

  return {
    async listStudies() {
      return [...state.studies].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      );
    },
    async getStudy(id) {
      return state.studies.find((s) => s.id === id) ?? null;
    },
    async createStudy(input: CreateStudyInput) {
      const study: FakeStudy = {
        id: `study_${++state.seq}`,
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
        // A freshly-created study is OPEN (not locked).
        lockedAt: null,
        // Monotonic createdAt so list ordering is deterministic in tests even
        // when two studies are created in the same millisecond.
        createdAt: new Date(Date.now() + state.seq),
      };
      state.studies.push(study);
      return study;
    },
    async setStudyLocked(studyId, locked) {
      const study = state.studies.find((s) => s.id === studyId);
      if (!study) return null;
      study.lockedAt = locked ? new Date() : null;
      return study;
    },
    async updateStudy(
      studyId,
      patch: UpdateStudyPatch,
    ): Promise<UpdateStudyResult | null> {
      const study = state.studies.find((s) => s.id === studyId);
      if (!study) return null;
      const completedCount = state.completions.filter(
        (c) => c.studyId === studyId,
      ).length;
      // The SAME pure integrity gate the Drizzle repo runs.
      const resolved = resolveStudyUpdate(study, patch, completedCount);
      if (!resolved.ok) return { ok: false, reason: resolved.reason };
      Object.assign(study, resolved.set);
      return { ok: true, study };
    },
    async deleteStudyIfEmpty(studyId): Promise<DeleteStudyResult | null> {
      const study = state.studies.find((s) => s.id === studyId);
      if (!study) return null;
      const completedCount = state.completions.filter(
        (c) => c.studyId === studyId,
      ).length;
      if (completedCount > 0) return { ok: false, reason: "has_completions" };
      // Mirror the repo's child cleanup: a 0-completion study may hold live
      // attempts (the fake tracks those) — drop them with the study.
      state.liveAttempts = state.liveAttempts.filter(
        (a) => a.studyId !== studyId,
      );
      state.studies = state.studies.filter((s) => s.id !== studyId);
      return { ok: true };
    },
    async getStudyStats(studyId): Promise<StudyStats> {
      const completions = state.completions.filter(
        (c) => c.studyId === studyId,
      ).length;
      const liveIssued = state.liveAttempts.filter(
        (a) => a.studyId === studyId,
      ).length;
      const target =
        state.studies.find((s) => s.id === studyId)?.targetCompletions ?? null;
      const filled = completions + liveIssued;
      const full = target !== null && filled >= target;
      const ps = byState(payoutsForStudy(studyId));
      let totalPaid = 0n;
      let outstanding = 0n;
      for (const s of ps) {
        // `held` bonuses have no ledger backing (build #7) — excluded from money
        // totals (mirrors operatorRepo.ts).
        if (s.state === "held") continue;
        if (s.state === "paid") totalPaid += s.amountPaise;
        else outstanding += s.amountPaise;
      }
      const totalCost = ps.reduce(
        (a, s) => (s.state === "held" ? a : a + s.amountPaise),
        0n,
      );
      return {
        completions,
        liveIssued,
        filled,
        targetCompletions: target,
        full,
        payoutsByState: ps,
        totalCostPaise: totalCost,
        totalPaidPaise: totalPaid,
        outstandingLiabilityPaise: outstanding,
      };
    },
    async listPayouts(opts = {}): Promise<PayoutRow[]> {
      const states = opts.states;
      return state.payouts
        .filter((p) => !states || states.includes(p.state))
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
        .slice(0, opts.limit ?? 200)
        .map((p) => {
          const c = state.completions.find((x) => x.id === p.completionId);
          return {
            id: p.id,
            studyId: c?.studyId ?? "?",
            studyName: c ? studyName(c.studyId) : "?",
            participantId: p.participantId,
            amountPaise: p.amountPaise,
            state: p.state,
            leg: p.leg ?? "base",
            utr: p.utr,
            providerRef: p.providerRef,
            createdAt: p.createdAt,
            updatedAt: p.updatedAt,
          };
        });
    },
    async listRecentCompletions(limit = 100): Promise<CompletionRow[]> {
      return [...state.completions]
        .sort((a, b) => b.verifiedAt.getTime() - a.verifiedAt.getTime())
        .slice(0, limit)
        .map((c) => {
          const legs = state.payouts.filter((x) => x.completionId === c.id);
          const base = legs.find((x) => (x.leg ?? "base") === "base");
          const bonus = legs.find((x) => x.leg === "bonus");
          return {
            id: c.id,
            studyId: c.studyId,
            studyName: studyName(c.studyId),
            attemptToken: c.token,
            arm: c.arm,
            durationS: c.durationS,
            attentionPass: c.attentionPass,
            verifiedAt: c.verifiedAt,
            payoutState: base?.state ?? null,
            amountPaise: base?.amountPaise ?? null,
            bonusState: bonus?.state ?? null,
            bonusPaise: bonus?.amountPaise ?? null,
          };
        });
    },
    async listWithheldBonuses(limit = 200): Promise<WithheldBonusRow[]> {
      const held = state.payouts.filter(
        (p) => p.leg === "bonus" && p.state === "held",
      );
      return held
        .map((p) => {
          const c = state.completions.find((x) => x.id === p.completionId);
          const base = state.payouts.find(
            (x) =>
              x.completionId === p.completionId && (x.leg ?? "base") === "base",
          );
          return {
            payoutId: p.id,
            completionId: p.completionId,
            studyId: c?.studyId ?? "?",
            studyName: c ? studyName(c.studyId) : "?",
            attemptToken: c?.token ?? "?",
            participantId: p.participantId,
            bonusPaise: p.amountPaise,
            baseState: base?.state ?? null,
            basePaise: base?.amountPaise ?? null,
            verifiedAt: c?.verifiedAt ?? new Date(0),
          };
        })
        .sort((a, b) => b.verifiedAt.getTime() - a.verifiedAt.getTime())
        .slice(0, limit);
    },
    async listFraudFlags(limit = 200): Promise<FraudFlagRow[]> {
      return [...state.fraud]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit)
        .map((f) => ({
          id: f.id,
          kind: f.kind,
          createdAt: f.createdAt,
          attemptId: f.attemptId,
          attemptToken: f.attemptToken,
          studyId: f.studyId,
          studyName: studyName(f.studyId),
        }));
    },
    async getMoneyView(): Promise<MoneyView> {
      const balances: LedgerBookBalance[] = state.accounts.map((a) => ({
        book: a.book,
        accountId: a.accountId,
        name: a.name,
        amountPaise: a.amountPaise,
      }));
      const byBook: Record<LedgerBook, bigint> = {
        cost: 0n,
        payout: 0n,
        cash: 0n,
      };
      for (const b of balances) byBook[b.book] += b.amountPaise;

      const perStudy = [...state.studies]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((s) => {
          const ps = payoutsForStudy(s.id);
          let totalCost = 0n;
          let totalPaid = 0n;
          let outstanding = 0n;
          for (const p of ps) {
            // `held` bonuses have no ledger backing (build #7) — excluded.
            if (p.state === "held") continue;
            totalCost += p.amountPaise;
            if (p.state === "paid") totalPaid += p.amountPaise;
            else outstanding += p.amountPaise;
          }
          return {
            studyId: s.id,
            studyName: s.name,
            completions: state.completions.filter((c) => c.studyId === s.id)
              .length,
            totalCostPaise: totalCost,
            totalPaidPaise: totalPaid,
            outstandingLiabilityPaise: outstanding,
          };
        });

      return { balances, byBook, perStudy };
    },
  };
}
