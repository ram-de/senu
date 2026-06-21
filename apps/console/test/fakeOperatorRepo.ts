import type {
  CompletionRow,
  CreateStudyInput,
  FraudFlagRow,
  LedgerBookBalance,
  MoneyView,
  OperatorRepo,
  PayoutRow,
  PayoutsByState,
  StudyListRow,
  StudyStats,
} from "@senu/db";
import type { FraudKind, LedgerBook, PayoutState } from "@senu/core";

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
        armField: input.armField,
        armValues: input.armValues,
        minTimeS: input.minTimeS,
        targetCompletions: input.targetCompletions,
        hmacSecretRef: input.hmacSecretRef,
        // Monotonic createdAt so list ordering is deterministic in tests even
        // when two studies are created in the same millisecond.
        createdAt: new Date(Date.now() + state.seq),
      };
      state.studies.push(study);
      return study;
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
        if (s.state === "paid") totalPaid += s.amountPaise;
        else outstanding += s.amountPaise;
      }
      const totalCost = ps.reduce((a, s) => a + s.amountPaise, 0n);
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
          const p = state.payouts.find((x) => x.completionId === c.id);
          return {
            id: c.id,
            studyId: c.studyId,
            studyName: studyName(c.studyId),
            attemptToken: c.token,
            arm: c.arm,
            durationS: c.durationS,
            attentionPass: c.attentionPass,
            verifiedAt: c.verifiedAt,
            payoutState: p?.state ?? null,
            amountPaise: p?.amountPaise ?? null,
          };
        });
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
