import type { PayoutState } from "@senu/core";
import { requireOperator } from "../../lib/auth";
import { operatorRepo } from "../../lib/stores";
import { ConsoleShell } from "../../components/ConsoleShell";
import { StatusPill } from "../../components/StatusPill";
import { ReconcileButton } from "../../components/ReconcileButton";
import { rupees, isUnresolved, isoDate } from "../../lib/format";

// Payouts monitor + actions (build #5/#4). Table by state with amount + UTR; a
// "Run reconcile" action; failed/reversed surfaced PROMINENTLY (outstanding
// liability needing manual resolution). Operator-gated.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALL_STATES: PayoutState[] = [
  "created",
  "held",
  "approved",
  "processing",
  "paid",
  "failed",
  "reversed",
];

export default async function PayoutsPage() {
  await requireOperator();
  const payouts = await operatorRepo().listPayouts({ limit: 500 });

  const byState = new Map<PayoutState, { count: number; amount: bigint }>();
  for (const s of ALL_STATES) byState.set(s, { count: 0, amount: 0n });
  for (const p of payouts) {
    const e = byState.get(p.state)!;
    e.count += 1;
    e.amount += p.amountPaise;
  }
  const unresolved = payouts.filter((p) => isUnresolved(p.state));
  const unresolvedPaise = unresolved.reduce((a, p) => a + p.amountPaise, 0n);

  return (
    <ConsoleShell
      active="/payouts"
      title="Payouts"
      sub={`${payouts.length} total`}
      actions={<ReconcileButton />}
    >
      {/* state summary strip */}
      <div className="kpi-strip">
        {ALL_STATES.map((s) => {
          const e = byState.get(s)!;
          const cls =
            s === "paid" ? " paid" : isUnresolved(s) ? " bad" : "";
          return (
            <div className="kpi" key={s}>
              <div className="k">{s}</div>
              <div className={"v tnum" + cls}>{e.count}</div>
              <div
                className="mono"
                style={{ fontSize: 11, color: "var(--senu-ink-faint)", marginTop: 2 }}
              >
                {rupees(e.amount)}
              </div>
            </div>
          );
        })}
      </div>

      {/* PROMINENT: failed / reversed — outstanding liability needing action */}
      {unresolved.length > 0 && (
        <>
          <div className="section-label" style={{ color: "var(--senu-error)" }}>
            ⚠ Needs manual resolution · {unresolved.length} payout(s) ·{" "}
            {rupees(unresolvedPaise)} outstanding
          </div>
          <div className="note">
            <code>failed</code>/<code>reversed</code> payouts: the money never
            left, so the earned liability stays outstanding (ARCHITECTURE.md build
            #4). Resolve manually, then retry via reconcile.
          </div>
          <div className="t-wrap" style={{ marginBottom: 18 }}>
            <table className="t">
              <thead>
                <tr>
                  <th>study</th>
                  <th>participant</th>
                  <th>state</th>
                  <th className="num">amount</th>
                  <th>utr</th>
                  <th>provider ref</th>
                  <th>updated</th>
                </tr>
              </thead>
              <tbody>
                {unresolved.map((p) => (
                  <tr key={p.id} className="unresolved">
                    <td className="disp">{p.studyName}</td>
                    <td>{p.participantId.slice(0, 10)}</td>
                    <td>
                      <StatusPill state={p.state} />
                    </td>
                    <td className="num">{rupees(p.amountPaise)}</td>
                    <td>{p.utr ?? "—"}</td>
                    <td style={{ color: "var(--senu-ink-faint)" }}>
                      {p.providerRef ?? "—"}
                    </td>
                    <td>{isoDate(p.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <div className="section-label">All payouts</div>
      {payouts.length === 0 ? (
        <div className="empty">No payouts yet.</div>
      ) : (
        <div className="t-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>study</th>
                <th>leg</th>
                <th>participant</th>
                <th>state</th>
                <th className="num">amount</th>
                <th>utr</th>
                <th>provider ref</th>
                <th>updated</th>
              </tr>
            </thead>
            <tbody>
              {payouts.map((p) => (
                <tr key={p.id} className={isUnresolved(p.state) ? "unresolved" : ""}>
                  <td className="disp">{p.studyName}</td>
                  <td>
                    <span className={"chip " + (p.leg === "bonus" ? "flag" : "clean")}>
                      {p.leg}
                    </span>
                  </td>
                  <td>{p.participantId.slice(0, 10)}</td>
                  <td>
                    <StatusPill state={p.state} />
                  </td>
                  <td className="num">
                    {/* paid is the only payout-green amount (§9); held bonus = amber */}
                    <span className={p.state === "paid" ? "s-paid" : ""}>
                      {rupees(p.amountPaise)}
                    </span>
                  </td>
                  <td>{p.utr ?? "—"}</td>
                  <td style={{ color: "var(--senu-ink-faint)" }}>
                    {p.providerRef ?? "—"}
                  </td>
                  <td>{isoDate(p.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ConsoleShell>
  );
}
