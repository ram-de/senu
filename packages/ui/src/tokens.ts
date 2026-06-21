/**
 * Shared design tokens stub — the canonical values live in
 * `design/system/DESIGN.md` ("The Festival Ledger"). This is a minimal import
 * surface so apps can reference brand constants from one place; the full token
 * set lands when participant/console screens are built (not this PR).
 *
 * NOTE (DESIGN §10 refuse list): payout-green is SACRED — confirmed money ONLY.
 */
export const SENU_TOKENS = {
  color: {
    ink: "#1A1714",
    payout: "#1B7A4B", // SACRED: confirmed ₹-in-account only
  },
} as const;

export type SenuTokens = typeof SENU_TOKENS;
