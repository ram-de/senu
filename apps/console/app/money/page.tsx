import { requireOperator } from "../../lib/auth";
import { operatorRepo } from "../../lib/stores";
import { ConsoleShell } from "../../components/ConsoleShell";
import { rupees } from "../../lib/format";

// Money view (build #5, DESIGN §7.2 / §9): cost / payout-liability / cash
// balances from the ledger, per study + overall, in INK (business money — NOT
// payout-green). Shows the cost breakdown. Operator-gated.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function MoneyPage() {
  await requireOperator();
  const money = await operatorRepo().getMoneyView();

  const totalCost = money.perStudy.reduce((a, s) => a + s.totalCostPaise, 0n);
  const totalPaid = money.perStudy.reduce((a, s) => a + s.totalPaidPaise, 0n);
  const totalOutstanding = money.perStudy.reduce(
    (a, s) => a + s.outstandingLiabilityPaise,
    0n,
  );

  return (
    <ConsoleShell active="/money" title="Money" sub="ledger · all in ink (§9)">
      <div className="note">
        Cost, payout liability and cash balances come from the double-entry
        ledger (ARCHITECTURE.md A4). All business money renders in{" "}
        <span className="tag">ink</span> — payout-green is reserved for confirmed{" "}
        <code>paid</code> participant money on the payouts/completions surfaces.
      </div>

      <div className="section-label">Ledger books</div>
      <div className="kpi-strip">
        <div className="kpi">
          <div className="k">Cost</div>
          <div className="v tnum">{rupees(money.byBook.cost)}</div>
        </div>
        <div className="kpi">
          <div className="k">Payout liability</div>
          <div className="v tnum">{rupees(money.byBook.payout)}</div>
        </div>
        <div className="kpi">
          <div className="k">Cash / bank-out</div>
          <div className="v tnum">{rupees(money.byBook.cash)}</div>
        </div>
      </div>

      <div className="section-label">Accounts</div>
      <div className="t-wrap">
        <table className="t">
          <thead>
            <tr>
              <th>book</th>
              <th>account</th>
              <th className="num">balance</th>
            </tr>
          </thead>
          <tbody>
            {money.balances.map((b) => (
              <tr key={b.accountId}>
                <td>{b.book}</td>
                <td className="disp">{b.name}</td>
                <td className="num">{rupees(b.amountPaise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="section-label">Cost breakdown · per study</div>
      {money.perStudy.length === 0 ? (
        <div className="empty">No studies yet.</div>
      ) : (
        <div className="t-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>study</th>
                <th className="num">completions</th>
                <th className="num">cost</th>
                <th className="num">paid out</th>
                <th className="num">outstanding</th>
              </tr>
            </thead>
            <tbody>
              {money.perStudy.map((s) => (
                <tr key={s.studyId}>
                  <td className="disp">{s.studyName}</td>
                  <td className="num">{s.completions}</td>
                  <td className="num">{rupees(s.totalCostPaise)}</td>
                  <td className="num">{rupees(s.totalPaidPaise)}</td>
                  <td className="num">
                    <span
                      className={
                        s.outstandingLiabilityPaise > 0n ? "s-processing" : ""
                      }
                    >
                      {rupees(s.outstandingLiabilityPaise)}
                    </span>
                  </td>
                </tr>
              ))}
              <tr>
                <td className="disp">Total</td>
                <td className="num">
                  {money.perStudy.reduce((a, s) => a + s.completions, 0)}
                </td>
                <td className="num">{rupees(totalCost)}</td>
                <td className="num">{rupees(totalPaid)}</td>
                <td className="num">{rupees(totalOutstanding)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </ConsoleShell>
  );
}
