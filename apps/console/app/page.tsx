import { requireOperator } from "../lib/auth";
import { operatorRepo } from "../lib/stores";
import { ConsoleShell } from "../components/ConsoleShell";
import { rupees, isUnresolved } from "../lib/format";

// Operator overview (build #5). At-a-glance: studies, completions, payouts
// needing resolution, and the money books. Operator-gated.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  await requireOperator();
  const repo = operatorRepo();

  const [studies, payouts, money] = await Promise.all([
    repo.listStudies(),
    repo.listPayouts({ limit: 1000 }),
    repo.getMoneyView(),
  ]);

  const totalCompletions = money.perStudy.reduce((a, s) => a + s.completions, 0);
  const paidCount = payouts.filter((p) => p.state === "paid").length;
  const unresolved = payouts.filter((p) => isUnresolved(p.state));
  const unresolvedPaise = unresolved.reduce((a, p) => a + p.amountPaise, 0n);

  return (
    <ConsoleShell active="/" title="Overview" sub={`${studies.length} studies · 2026-W25`}>
      <div className="kpi-strip">
        <div className="kpi">
          <div className="k">Studies</div>
          <div className="v tnum">{studies.length}</div>
        </div>
        <div className="kpi">
          <div className="k">Completions</div>
          <div className="v tnum">{totalCompletions}</div>
        </div>
        <div className="kpi">
          <div className="k">Payouts · paid</div>
          {/* confirmed participant money → payout-green */}
          <div className="v tnum paid">{paidCount}</div>
        </div>
        <div className="kpi">
          <div className="k">Needs resolution</div>
          <div className={"v tnum" + (unresolved.length ? " bad" : "")}>
            {unresolved.length}
          </div>
        </div>
      </div>

      <div className="note">
        Business money (cost · spend · outstanding liability) renders in{" "}
        <span className="tag">ink</span>; only confirmed <code>paid</code>{" "}
        participant money is payout-green (DESIGN §9).
      </div>

      <div className="section-label">Ledger books · all studies</div>
      <div className="kpi-strip">
        <div className="kpi">
          <div className="k">Cost (ledger)</div>
          <div className="v tnum">{rupees(money.byBook.cost)}</div>
        </div>
        <div className="kpi">
          <div className="k">Payout liability (ledger)</div>
          <div className="v tnum">{rupees(money.byBook.payout)}</div>
        </div>
        <div className="kpi">
          <div className="k">Cash / bank-out (ledger)</div>
          <div className="v tnum">{rupees(money.byBook.cash)}</div>
        </div>
        <div className="kpi">
          <div className="k">Unresolved liability</div>
          <div className={"v tnum" + (unresolvedPaise > 0n ? " bad" : "")}>
            {rupees(unresolvedPaise)}
          </div>
        </div>
      </div>

      {unresolved.length > 0 && (
        <div className="note">
          {unresolved.length} payout(s) are <code>failed</code>/
          <code>reversed</code> — outstanding liability needing manual
          resolution. See{" "}
          <a href="/payouts" style={{ textDecoration: "underline" }}>
            Payouts
          </a>
          .
        </div>
      )}
    </ConsoleShell>
  );
}
