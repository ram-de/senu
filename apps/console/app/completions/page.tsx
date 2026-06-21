import { requireOperator } from "../../lib/auth";
import { operatorRepo } from "../../lib/stores";
import { ConsoleShell } from "../../components/ConsoleShell";
import { StatusPill } from "../../components/StatusPill";
import { rupees, clock, duration } from "../../lib/format";

// Completions monitor (build #5, read-only): recent completions — study, attempt
// token, arm, duration, attention, verified-at, payout state. Operator-gated.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function CompletionsPage() {
  await requireOperator();
  const rows = await operatorRepo().listRecentCompletions(100);

  return (
    <ConsoleShell
      active="/completions"
      title="Completions"
      sub={`${rows.length} recent · read-only`}
    >
      <div className="note">
        Verified completions, newest first. The arm is task-reported (Mode A);
        Senu records, it does not assign (DESIGN §7.3).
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
                <th>payout</th>
                <th className="num">amount</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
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
                    <span className={c.payoutState === "paid" ? "s-paid" : ""}>
                      {rupees(c.amountPaise)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ConsoleShell>
  );
}
