import { and, eq, isNull, sql } from "drizzle-orm";
import type {
  LedgerLeg,
  PayoutLeg,
  PayoutRecord,
  PayoutState,
  PayoutStore,
  PayoutTx,
} from "@senu/core";
import type { SenuDatabase } from "../client.js";
import { ledgerBalances, ledgerEntries, ledgerTxns, payouts } from "../schema.js";

/**
 * Drizzle-backed PayoutStore (build #4 — the payout state machine).
 *
 * - `markProcessing` advances `created → processing` with a state-guarded UPDATE
 *   (WHERE state='created'); a racing processor that already advanced the row
 *   gets 0 rows ⇒ false, so we never create a second provider payout.
 * - `transition` opens a real Postgres transaction, locks the row FOR UPDATE,
 *   and runs the caller's terminal logic + ledger settlement THROUGH the same tx
 *   so state change and books move atomically (A4). The tx handle extends
 *   `LedgerTx` so `postInTx` writes through it.
 * - The sweep/poll lists are bounded scans the reconciler uses (build #6).
 */
export function createPayoutStore(db: SenuDatabase): PayoutStore {
  return {
    async getById(payoutId) {
      const [row] = await db.select().from(payouts).where(eq(payouts.id, payoutId));
      return row ? toRecord(row) : null;
    },

    async getByProviderRef(providerRef) {
      const [row] = await db
        .select()
        .from(payouts)
        .where(eq(payouts.providerRef, providerRef));
      return row ? toRecord(row) : null;
    },

    async getBonusByCompletion(completionId) {
      const [row] = await db
        .select()
        .from(payouts)
        .where(
          and(
            eq(payouts.completionId, completionId),
            eq(payouts.leg, "bonus"),
          ),
        );
      return row ? toRecord(row) : null;
    },

    async markProcessing(payoutId, providerRef) {
      const updated = await db
        .update(payouts)
        .set({ state: "processing", providerRef, updatedAt: new Date() })
        // State guard: only a row still in `created` advances. Idempotent.
        .where(and(eq(payouts.id, payoutId), eq(payouts.state, "created")))
        .returning({ id: payouts.id });
      return updated.length > 0;
    },

    async transition<T>(
      payoutId: string,
      fn: (current: PayoutRecord, tx: PayoutTx) => Promise<T>,
    ): Promise<T> {
      return db.transaction(async (txdb) => {
        // Lock the row so two concurrent terminal events serialize (no double
        // settlement). Drizzle has no `.for('update')` on every dialect helper
        // here, so use a raw locking select.
        const locked = await txdb
          .select()
          .from(payouts)
          .where(eq(payouts.id, payoutId))
          .for("update");
        const row = locked[0];

        const tx: PayoutTx = {
          async setState(id, state, utr) {
            await txdb
              .update(payouts)
              .set({ state, utr, updatedAt: new Date() })
              .where(eq(payouts.id, id));
          },
          // Ledger ops write through the SAME Postgres transaction (A4).
          async insertTxn(input) {
            const [t] = await txdb
              .insert(ledgerTxns)
              .values({ kind: input.kind, ref: input.ref })
              .returning({ id: ledgerTxns.id });
            if (!t) throw new Error("failed to insert ledger txn");
            return { id: t.id };
          },
          async insertEntries(txnId: string, legs: LedgerLeg[], currency: string) {
            await txdb.insert(ledgerEntries).values(
              legs.map((leg) => ({
                txnId,
                accountId: leg.accountId,
                direction: leg.direction,
                amountPaise: leg.amountPaise,
                currency,
              })),
            );
          },
          async bumpBalance(accountId: string, delta: bigint) {
            await txdb
              .insert(ledgerBalances)
              .values({ accountId, amountPaise: delta })
              .onConflictDoUpdate({
                target: ledgerBalances.accountId,
                set: {
                  amountPaise: sql`${ledgerBalances.amountPaise} + ${delta}`,
                },
              });
          },
          async getBalance(accountId: string) {
            const [b] = await txdb
              .select({ amountPaise: ledgerBalances.amountPaise })
              .from(ledgerBalances)
              .where(eq(ledgerBalances.accountId, accountId));
            return b?.amountPaise ?? 0n;
          },
        };

        // `current` is the locked row (or a null-ish record if missing). The
        // caller's fn decides legality; we just give it the row + tx.
        return fn(row ? toRecord(row) : (undefined as unknown as PayoutRecord), tx);
      });
    },

    async listCreatedWithoutProviderRef(limit) {
      const rows = await db
        .select()
        .from(payouts)
        .where(and(eq(payouts.state, "created"), isNull(payouts.providerRef)))
        .limit(limit);
      return rows.map(toRecord);
    },

    async listProcessing(limit) {
      const rows = await db
        .select()
        .from(payouts)
        .where(eq(payouts.state, "processing"))
        .limit(limit);
      return rows.map(toRecord);
    },
  };
}

function toRecord(row: typeof payouts.$inferSelect): PayoutRecord {
  return {
    id: row.id,
    completionId: row.completionId,
    participantId: row.participantId,
    amountPaise: row.amountPaise,
    state: row.state as PayoutState,
    leg: row.leg as PayoutLeg,
    utr: row.utr,
    idempotencyKey: row.idempotencyKey,
    providerRef: row.providerRef,
  };
}
