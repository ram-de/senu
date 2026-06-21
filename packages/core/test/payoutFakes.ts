import type {
  LedgerLeg,
  PayoutLeg,
  PayoutRecord,
  PayoutState,
  PayoutStore,
  PayoutTx,
} from "../src/index.js";

/**
 * In-memory PayoutStore fake (no DB). Models the real store's guarantees:
 *  - `markProcessing` only advances a row still in `created` (state guard).
 *  - `transition` gives the caller the current row + a tx whose ledger writes go
 *    to a STAGING copy discarded on throw (atomic settlement + state change).
 * Tracks ledger txns + a signed balance cache so settlement balances are
 * assertable.
 */

export interface FakeLedgerJournal {
  txns: { id: string; kind: string; ref: string | null }[];
  entries: (LedgerLeg & { txnId: string })[];
  balances: Map<string, bigint>;
}

export interface SeedPayout {
  id: string;
  completionId?: string;
  participantId?: string;
  amountPaise: bigint;
  state?: PayoutState;
  leg?: PayoutLeg;
  idempotencyKey: string;
  providerRef?: string | null;
  utr?: string | null;
}

export function createFakePayoutStore(seed: SeedPayout[] = []): {
  store: PayoutStore;
  payouts: Map<string, PayoutRecord>;
  ledger: FakeLedgerJournal;
} {
  const payouts = new Map<string, PayoutRecord>();
  for (const s of seed) {
    payouts.set(s.id, {
      id: s.id,
      completionId: s.completionId ?? `comp_${s.id}`,
      participantId: s.participantId ?? `part_${s.id}`,
      amountPaise: s.amountPaise,
      state: s.state ?? "created",
      leg: s.leg ?? "base",
      utr: s.utr ?? null,
      idempotencyKey: s.idempotencyKey,
      providerRef: s.providerRef ?? null,
    });
  }

  const ledger: FakeLedgerJournal = { txns: [], entries: [], balances: new Map() };
  let seq = 0;

  const store: PayoutStore = {
    async getById(id) {
      const p = payouts.get(id);
      return p ? { ...p } : null;
    },
    async getByProviderRef(providerRef) {
      for (const p of payouts.values()) {
        if (p.providerRef === providerRef) return { ...p };
      }
      return null;
    },
    async getBonusByCompletion(completionId) {
      for (const p of payouts.values()) {
        if (p.completionId === completionId && p.leg === "bonus") {
          return { ...p };
        }
      }
      return null;
    },
    async markProcessing(id, providerRef) {
      const p = payouts.get(id);
      if (!p || p.state !== "created") return false;
      payouts.set(id, { ...p, state: "processing", providerRef });
      return true;
    },
    async transition<T>(
      id: string,
      fn: (current: PayoutRecord, tx: PayoutTx) => Promise<T>,
    ): Promise<T> {
      const current = payouts.get(id);
      // Staging copy of ledger + the row, discarded on throw.
      const stagedTxns = [...ledger.txns];
      const stagedEntries = [...ledger.entries];
      const stagedBalances = new Map(ledger.balances);
      let stagedRow = current ? { ...current } : current;

      const tx: PayoutTx = {
        async setState(pid, state, utr) {
          if (stagedRow && stagedRow.id === pid) {
            stagedRow = { ...stagedRow, state, utr };
          }
        },
        async insertTxn(input) {
          const txnId = `txn_${++seq}`;
          stagedTxns.push({ id: txnId, kind: input.kind, ref: input.ref });
          return { id: txnId };
        },
        async insertEntries(txnId, legs) {
          for (const leg of legs) stagedEntries.push({ ...leg, txnId });
        },
        async bumpBalance(accountId, delta) {
          stagedBalances.set(accountId, (stagedBalances.get(accountId) ?? 0n) + delta);
        },
        async getBalance(accountId) {
          return stagedBalances.get(accountId) ?? 0n;
        },
      };

      const result = await fn(
        current ? { ...current } : (undefined as unknown as PayoutRecord),
        tx,
      ); // throws ⇒ staging discarded.

      // Commit.
      ledger.txns.splice(0, ledger.txns.length, ...stagedTxns);
      ledger.entries.splice(0, ledger.entries.length, ...stagedEntries);
      ledger.balances.clear();
      for (const [k, v] of stagedBalances) ledger.balances.set(k, v);
      if (stagedRow) payouts.set(stagedRow.id, stagedRow);
      return result;
    },
    async listCreatedWithoutProviderRef(limit) {
      return [...payouts.values()]
        .filter((p) => p.state === "created" && !p.providerRef)
        .slice(0, limit)
        .map((p) => ({ ...p }));
    },
    async listProcessing(limit) {
      return [...payouts.values()]
        .filter((p) => p.state === "processing")
        .slice(0, limit)
        .map((p) => ({ ...p }));
    },
  };

  return { store, payouts, ledger };
}
