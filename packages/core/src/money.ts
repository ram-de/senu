/**
 * Money in Senu is ALWAYS integer paise (1 rupee = 100 paise). Never floats.
 * (ARCHITECTURE.md A3: ₹ end-to-end, single-currency.) All amounts crossing a
 * boundary are validated to be safe, non-negative integers.
 */

export const PAISE_PER_RUPEE = 100;

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

/** A branded integer-paise amount. Use the helpers below to construct it. */
export type Paise = number & { readonly __brand: "Paise" };

function assertSafeInt(n: number, label: string): void {
  if (!Number.isInteger(n)) {
    throw new MoneyError(`${label} must be an integer number of paise, got ${n}`);
  }
  if (!Number.isSafeInteger(n)) {
    throw new MoneyError(`${label} exceeds the safe integer range: ${n}`);
  }
}

/** Construct a Paise value, asserting it is a safe, non-negative integer. */
export function paise(n: number): Paise {
  assertSafeInt(n, "amount");
  if (n < 0) {
    throw new MoneyError(`amount must be non-negative, got ${n}`);
  }
  return n as Paise;
}

/** Convert whole or fractional rupees to integer paise (rounded to nearest paisa). */
export function rupeesToPaise(rupees: number): Paise {
  if (!Number.isFinite(rupees)) {
    throw new MoneyError(`rupees must be finite, got ${rupees}`);
  }
  // Round to nearest paisa to avoid binary float drift (e.g. 1.1 * 100).
  return paise(Math.round(rupees * PAISE_PER_RUPEE));
}

export function addPaise(a: Paise, b: Paise): Paise {
  return paise(a + b);
}

export function subPaise(a: Paise, b: Paise): Paise {
  return paise(a - b);
}

/**
 * Format integer paise as a ₹ string, e.g. 3050 → "₹30.50".
 * Display-only; never re-parse a formatted string back into money.
 */
export function formatPaise(
  amount: number,
  opts: { symbol?: string } = {},
): string {
  assertSafeInt(amount, "amount");
  const symbol = opts.symbol ?? "₹";
  const sign = amount < 0 ? "-" : "";
  const abs = Math.abs(amount);
  const rupees = Math.floor(abs / PAISE_PER_RUPEE);
  const remainder = abs % PAISE_PER_RUPEE;
  // Indian grouping (lakh/crore) on the rupee portion.
  const grouped = groupIndian(rupees);
  const paisaPart = remainder.toString().padStart(2, "0");
  return `${sign}${symbol}${grouped}.${paisaPart}`;
}

/** Group an integer with the Indian numbering system: 1234567 → "12,34,567". */
function groupIndian(n: number): string {
  const s = n.toString();
  if (s.length <= 3) return s;
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3);
  const groupedRest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${groupedRest},${last3}`;
}
