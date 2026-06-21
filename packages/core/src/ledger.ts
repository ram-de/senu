import type { LedgerLeg, LedgerStore, LedgerTx, PostedTxn } from "./repos.js";

/**
 * Double-entry, append-only journal with a cached balance per account
 * (ARCHITECTURE.md A4). Every money mutation goes through `post()`. The
 * Σdebits === Σcredits invariant is enforced here, in code, and exercised in
 * tests. Reads use the balance cache, never SUM-the-journal.
 */

export class LedgerImbalanceError extends Error {
  readonly debits: bigint;
  readonly credits: bigint;
  constructor(debits: bigint, credits: bigint) {
    super(
      `ledger txn imbalanced: Σdebits=${debits} paise !== Σcredits=${credits} paise`,
    );
    this.name = "LedgerImbalanceError";
    this.debits = debits;
    this.credits = credits;
  }
}

export class LedgerValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LedgerValidationError";
  }
}

export interface PostInput {
  kind: string;
  ref: string | null;
  legs: LedgerLeg[];
  currency?: string;
}

/** Signed delta a leg applies to its account's balance cache. */
function legDelta(leg: LedgerLeg): bigint {
  return leg.direction === "debit" ? leg.amountPaise : -leg.amountPaise;
}

/**
 * Post a balanced double-entry transaction. Writes all legs in ONE DB
 * transaction and updates the balance cache atomically in the same transaction.
 *
 * Convention: a `debit` increases an account's balance, a `credit` decreases it.
 * The cache is therefore a signed running total per account; reconciliation
 * reads it directly.
 */
export async function post(
  store: LedgerStore,
  input: PostInput,
): Promise<PostedTxn> {
  return store.transaction((tx) => postInTx(tx, input));
}

/**
 * Post a balanced txn using an ALREADY-OPEN ledger transaction handle. This lets
 * a larger money mutation (e.g. `applyCompletion`) fold the ledger cost txn into
 * the SAME database transaction as its other writes, so the whole thing is
 * all-or-nothing (ARCHITECTURE.md A4 + P0-1). `post()` above is the standalone
 * convenience that opens its own transaction.
 *
 * The Σdebits === Σcredits invariant and per-leg validation are enforced here,
 * so they hold whether a caller posts standalone or inside a shared tx.
 */
export async function postInTx(
  tx: LedgerTx,
  input: PostInput,
): Promise<PostedTxn> {
  if (input.legs.length < 2) {
    throw new LedgerValidationError(
      "a double-entry txn needs at least two legs",
    );
  }

  let debits = 0n;
  let credits = 0n;
  for (const leg of input.legs) {
    if (leg.amountPaise <= 0n) {
      throw new LedgerValidationError(
        `leg amount must be a positive paise integer, got ${leg.amountPaise}`,
      );
    }
    if (leg.direction === "debit") debits += leg.amountPaise;
    else credits += leg.amountPaise;
  }

  if (debits !== credits) {
    throw new LedgerImbalanceError(debits, credits);
  }

  const currency = input.currency ?? "INR";

  const txn = await tx.insertTxn({ kind: input.kind, ref: input.ref });
  await tx.insertEntries(txn.id, input.legs, currency);
  for (const leg of input.legs) {
    await tx.bumpBalance(leg.accountId, legDelta(leg));
  }
  return { txnId: txn.id, legs: input.legs };
}

/** Read a cached balance (never sums the journal). */
export async function balanceOf(
  store: LedgerStore,
  accountId: string,
): Promise<bigint> {
  return store.transaction((tx) => tx.getBalance(accountId));
}
