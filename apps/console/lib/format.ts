import { formatPaise, type PayoutState } from "@senu/core";

/** Format integer-paise (bigint) as a ₹ string, Indian grouping (DESIGN §6). */
export function rupees(amountPaise: bigint | null | undefined): string {
  if (amountPaise === null || amountPaise === undefined) return "—";
  return formatPaise(Number(amountPaise));
}

/** A payout state IS confirmed participant money only when `paid` (§9). */
export function isConfirmedMoney(state: PayoutState | null): boolean {
  return state === "paid";
}

/** Map a payout state to its status CSS class. */
export function payoutStatusClass(state: PayoutState | null): string {
  return state ? `s-${state}` : "s-created";
}

/** Terminal-but-unsettled states that need manual operator resolution (#4). */
export function isUnresolved(state: PayoutState | null): boolean {
  return state === "failed" || state === "reversed";
}

/** Short HH:MM:SS clock from a Date (operator tables read at a glance). */
export function clock(d: Date): string {
  return d.toISOString().slice(11, 19);
}

/** ISO date (yyyy-mm-dd) for table date cells. */
export function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Human duration from seconds, e.g. 291 → "4m 51s". */
export function duration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, "0")}s` : `${s}s`;
}
