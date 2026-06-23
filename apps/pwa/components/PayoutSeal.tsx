"use client";
import { useEffect, useRef, useState } from "react";
import type { StringKey } from "../lib/i18n";

/**
 * The Payout Seal — "நாணயம் / The Seal" (DESIGN §5 signature moment #1 / §6
 * receipt; redesign mock 04). The hero confirmation when a completion lands: a
 * white receipt sheet carrying a ring-press seal that STAMPS in, the ₹ figure in
 * Martian Mono with a single subtle gold-foil sweep, an honest status line, a
 * small receipt of the rows we genuinely have, and a "razorpay · upi" trust foot.
 *
 * Because payout is ASYNC (build #4 runs the RazorpayX state machine), the seal
 * confirms EARNED + "Human verified · sending…" by default. It only reads
 * "Landed · your bank will confirm" — and only then is payout-green load-bearing
 * — when `confirmed` (a `paid` payout, §9) is true. No confetti, no coin-drop, no
 * particle/spark of any kind (refuse list §9): the celebration is the SEAL and
 * the RECEIPT, never the money raining down.
 *
 * DATA HONESTY (this is a money receipt, §8.1): we show ONLY rows we can fill
 * with the participant's REAL data — the task title and the amount. The mock's
 * "Paid to priya@oksbi" / "UTR 4421 8830" are PLACEHOLDERS; the participant's VPA
 * and the UPI reference are NOT in scope at the seal moment (the status route
 * returns neither), so those rows are OMITTED rather than fabricated.
 *
 * Frequency-gated (§5): the stamp + foil sweep fire once on mount, never loop,
 * and the WHOLE motion collapses to a crossfade under `prefers-reduced-motion`
 * (CSS @media at the bottom of globals.css).
 */
export function PayoutSeal({
  tr,
  taskTitle,
  amountFormatted,
  confirmed,
  onContinue,
}: {
  tr: (k: StringKey) => string;
  /** The REAL task title (plumbed from started.task.title). Honest receipt row. */
  taskTitle: string;
  amountFormatted: string;
  /** A `paid` payout — the ONLY state that earns payout-green + "Landed" copy (§9). */
  confirmed: boolean;
  onContinue: () => void;
}) {
  // The amount's one-shot gold-foil sweep: arm it a beat after mount so it reads
  // as a deliberate flourish on the struck figure, not a loading shimmer. Under
  // prefers-reduced-motion the CSS @media zeroes the animation regardless.
  const [shine, setShine] = useState(false);
  const armed = useRef(false);
  useEffect(() => {
    if (armed.current) return;
    armed.current = true;
    const t = setTimeout(() => setShine(true), 360);
    return () => clearTimeout(t);
  }, []);

  return (
    <main className="screen" data-screen="seal">
      <div className="receipt-screen">
        <div className="receipt seal-sheet">
          <div className="perf" />
          {/* data-confirmed gates payout-green (§9): the seal is a MAROON
              "completion verified · sending…" stamp until the rupees actually
              land (`paid`), and only then turns payout-green. */}
          <div className="receipt-inner" data-confirmed={confirmed}>
            {/* Ring-press seal: three concentric rings + the verified check,
                stamping in once on mount (CSS .seal.stamp). The MAROON→payout
                gating is inherited from [data-confirmed] on the wrapper. */}
            <div className="seal stamp seal-rings" data-testid="payout-seal">
              <svg width="76" height="76" viewBox="0 0 100 100" aria-hidden>
                <g className="seal-press">
                  <circle className="seal-ring" cx="50" cy="50" r="45" />
                  <circle className="seal-ring" cx="50" cy="50" r="37" />
                  <circle className="seal-ring" cx="50" cy="50" r="29" />
                  <path
                    className="seal-check"
                    d="M37 51l9 9 18-20"
                    fill="none"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </g>
              </svg>
            </div>
            <div className="seal-verified">{tr("seal_verified_label")}</div>
            {/* The amount + a single one-shot gold foil sweep. INK/maroon until
                confirmed; payout-green only once landed (§9, via [data-confirmed]). */}
            <div
              className={`amount tnum seal-amount${shine ? " shine" : ""}`}
              data-testid="seal-amount"
            >
              <span className="seal-amount-fig">{amountFormatted}</span>{" "}
              {tr("earned_title")}
              <span className="seal-foil" aria-hidden />
            </div>
            {/* HONEST status (§8.1): "Human verified · sending…" while unconfirmed;
                "Landed · your bank will confirm" only once paid. Never "Paid"
                before confirmed. */}
            <div className="seal-status" data-confirmed={confirmed}>
              {confirmed ? tr("seal_status_landed") : tr("seal_status_sending")}
            </div>

            <div className="seal-divider" aria-hidden />

            {/* Receipt rows — ONLY the data we genuinely have at the seal moment.
                Task title + amount are real. The participant's VPA ("Paid to") and
                the UPI ref (UTR) are NOT in scope (status route returns neither),
                so those rows are OMITTED rather than invented (§8.1). */}
            <div className="seal-rows">
              <div className="seal-row" data-testid="seal-row-task">
                <span>{tr("seal_row_task")}</span>
                <b>{taskTitle}</b>
              </div>
              <div className="seal-row" data-testid="seal-row-status">
                <span>{tr("seal_row_status")}</span>
                <span className="seal-row-v" data-confirmed={confirmed}>
                  {confirmed
                    ? tr("seal_status_landed")
                    : tr("seal_status_sending")}
                </span>
              </div>
            </div>

            <div className="seal-btns">
              {/* "View passbook" → the existing onContinue (→ passbook/earnings).
                  No copy-UTR / share buttons: there's no real UTR to copy and a
                  dead/fake action would betray the receipt's trust (§9 restraint). */}
              <button
                className="btn btn-primary seal-pri"
                onClick={onContinue}
                data-testid="seal-passbook"
              >
                {tr("seal_view_passbook")}
              </button>
            </div>

            <div className="seal-foot">{tr("seal_trust_foot")}</div>
          </div>
        </div>
      </div>
    </main>
  );
}
