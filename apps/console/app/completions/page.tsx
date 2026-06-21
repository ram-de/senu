import { requireOperator } from "../../lib/auth";
import { operatorRepo } from "../../lib/stores";
import { ConsoleShell } from "../../components/ConsoleShell";
import { StatusPill } from "../../components/StatusPill";
import { BonusActions } from "../../components/BonusActions";
import { rupees, clock, duration } from "../../lib/format";

// Completions monitor + per-completion bonus panel (build #5 read model, build #7
// actions): recent completions — study, token, arm, duration, attention, verified,
// the BASE payout, and the EFFORT-BONUS leg with Approve/Re-flag actions where the
// bonus is still gateable. Operator-gated.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// A held / created / processing bonus is NOT confirmed money — INK/AMBER, never
// payout-green (§9). Only a `paid` bonus settles green.
const HOLDABLE = new Set(["held", "created"]);

export default async function CompletionsPage() {
  await requireOperator();
  const rows = await operatorRepo().listRecentCompletions(100);

  return (
    <ConsoleShell
      active="/completions"
      title="Completions"
      sub={`${rows.length} recent`}
    >
      <div className="note">
        Verified completions, newest first. The arm is task-reported (Mode A);
        Senu records, it does not assign (DESIGN §7.3). The <strong>base</strong>{" "}
        auto-pays on a clean completion; the <strong>effort-bonus</strong> is a
        separate, gated leg (build #7) — <code>held</code> bonuses sit amber until
        you Approve, and only turn green once they actually settle (§9).
      </div>
      {rows.length === 0 ? (
        <div className="empty">No completions yet.</div>
      ) : (
        <div className="t-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>study</th>
                <th>attempt token</th>
                <th>arm</th>
                <th>duration</th>
                <th>attention</th>
                <th>verified</th>
                <th>base</th>
                <th className="num">base ₹</th>
                <th>bonus</th>
                <th className="num">bonus ₹</th>
                <th>actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const hasBonus = c.bonusState !== null;
                const canApprove = c.bonusState === "held";
                const canReflag =
                  c.bonusState !== null && HOLDABLE.has(c.bonusState);
                return (
                  <tr key={c.id}>
                    <td className="disp">{c.studyName}</td>
                    <td style={{ color: "var(--senu-ink-faint)" }}>
                      {c.attemptToken.slice(0, 14)}…
                    </td>
                    <td>{c.arm ?? "—"}</td>
                    <td>{duration(c.durationS)}</td>
                    <td>
                      {c.attentionPass ? (
                        <span className="chip pass">✓ pass</span>
                      ) : (
                        <span className="chip flag">⚑ fail</span>
                      )}
                    </td>
                    <td>{clock(c.verifiedAt)}</td>
                    <td>
                      <StatusPill state={c.payoutState} />
                    </td>
                    <td className="num">
                      {/* base is payout-green ONLY when paid (§9) */}
                      <span className={c.payoutState === "paid" ? "s-paid" : ""}>
                        {rupees(c.amountPaise)}
                      </span>
                    </td>
                    <td>{hasBonus ? <StatusPill state={c.bonusState} /> : "—"}</td>
                    <td className="num">
                      {hasBonus ? (
                        // bonus is payout-green ONLY when paid (§9); held/created
                        // stay ink/amber.
                        <span
                          className={c.bonusState === "paid" ? "s-paid" : ""}
                        >
                          {rupees(c.bonusPaise)}
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      {hasBonus && (canApprove || canReflag) ? (
                        <BonusActions
                          completionId={c.id}
                          canApprove={canApprove}
                          canReflag={canReflag}
                        />
                      ) : (
                        <span style={{ color: "var(--senu-ink-faint)" }}>—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </ConsoleShell>
  );
}
