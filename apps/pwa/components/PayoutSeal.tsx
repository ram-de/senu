"use client";
import type { StringKey } from "../lib/i18n";

/**
 * The Payout Seal (DESIGN §5 signature moment #1 / §6 receipt). The hero
 * confirmation when a completion lands: a circular verified-green seal STAMPS in
 * (scale 1.15→1, ease-out-quint), the ₹ figure sits in Anek 700, and the line
 * below says where the money is going.
 *
 * Because payout is ASYNC (build #4 runs the RazorpayX state machine), the seal
 * confirms EARNED + "money on its way" by default. It only reads "Paid to your
 * UPI" — and only then is payout-green load-bearing — when `confirmed` (a `paid`
 * payout, §9) is true. No confetti, no coin-drop (refuse list §9).
 *
 * Frequency-gated (§5): the stamp + count fire once on mount, never loop, and the
 * whole motion collapses to a crossfade under `prefers-reduced-motion` (CSS).
 */
export function PayoutSeal({
  tr,
  amountFormatted,
  confirmed,
  onContinue,
}: {
  tr: (k: StringKey) => string;
  amountFormatted: string;
  /** A `paid` payout — the ONLY state that earns payout-green + "Paid" copy (§9). */
  confirmed: boolean;
  onContinue: () => void;
}) {
  return (
    <main className="screen" data-screen="seal">
      <div className="receipt-screen">
        <div className="receipt">
          <div className="perf" />
          {/* data-confirmed gates payout-green (§9): the seal is a MAROON
              "completion verified" stamp until the rupees actually land
              (`paid`), and only then turns payout-green. */}
          <div className="receipt-inner" data-confirmed={confirmed}>
            <div className="seal stamp" data-testid="payout-seal">
              <svg width="38" height="38" viewBox="0 0 38 38" aria-hidden>
                <path
                  d="M9 19.5l6.5 6.5L29 11.5"
                  stroke="currentColor"
                  strokeWidth="3.2"
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <div className="seal-verified">VERIFIED</div>
            <div className="amount tnum" data-testid="seal-amount">
              {amountFormatted} {tr("earned_title")}
            </div>
            <div className="seal-status" data-confirmed={confirmed}>
              {confirmed ? tr("earned_paid") : tr("earned_on_its_way")}
            </div>
          </div>
        </div>
        <button className="btn btn-primary" style={{ marginTop: 22 }} onClick={onContinue}>
          {tr("earned_view_earnings")}
        </button>
      </div>
    </main>
  );
}
