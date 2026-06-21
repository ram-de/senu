import { eq, sql } from "drizzle-orm";
import type { LedgerLeg, LedgerStore, LedgerTx } from "@senu/core";
import type { SenuDatabase } from "../client.js";
import { ledgerBalances, ledgerEntries, ledgerTxns } from "../schema.js";

/**
 * Drizzle-backed LedgerStore (ARCHITECTURE.md A4). `transaction()` opens a real
 * Postgres transaction; all legs + the balance-cache bump happen inside it, so a
 * crash mid-post rolls back atomically. The balance cache is upserted with a
 * signed delta — reads never SUM the journal.
 */
export function createLedgerStore(db: SenuDatabase): LedgerStore {
  return {
    async transaction<T>(fn: (tx: LedgerTx) => Promise<T>): Promise<T> {
      return db.transaction(async (txdb) => {
        const tx: LedgerTx = {
          async insertTxn(input) {
            const [row] = await txdb
              .insert(ledgerTxns)
              .values({ kind: input.kind, ref: input.ref })
              .returning({ id: ledgerTxns.id });
            if (!row) throw new Error("failed to insert ledger txn");
            return { id: row.id };
          },
          async insertEntries(
            txnId: string,
            legs: LedgerLeg[],
            currency: string,
          ) {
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
            const [row] = await txdb
              .select({ amountPaise: ledgerBalances.amountPaise })
              .from(ledgerBalances)
              .where(eq(ledgerBalances.accountId, accountId));
            return row?.amountPaise ?? 0n;
          },
        };
        return fn(tx);
      });
    },
  };
}
