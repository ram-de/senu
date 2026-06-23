import { notFound } from "next/navigation";
import { requireOperator } from "../../../lib/auth";
import { operatorRepo } from "../../../lib/stores";
import { ConsoleShell } from "../../../components/ConsoleShell";
import { StatusPill } from "../../../components/StatusPill";
import { StudyLockActions } from "../../../components/StudyLockActions";
import { StudyEditActions } from "../../../components/StudyEditActions";
import { ExportControls } from "../../../components/ExportControls";
import { getBehaviorSchema } from "@senu/core";
import { rupees } from "../../../lib/format";

// Per-study detail + stats (build #5): completions count, payouts by state,
// total cost/spend, outstanding liability. Operator-gated.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function StudyDetailPage({
  params,
}: {
  params: Promise<{ studyId: string }>;
}) {
  await requireOperator();
  const { studyId } = await params;
  const repo = operatorRepo();

  const study = await repo.getStudy(studyId);
  if (!study) notFound();
  const stats = await repo.getStudyStats(studyId);

  // Budget cap (build: study budget cap). Budget is derived = target × price.
  const capped = stats.targetCompletions !== null;
  const budgetPaise = capped
    ? BigInt(stats.targetCompletions as number) * study.pricePaise
    : null;
  // Spent = recognized cost so far (one COST txn per completion). Remaining is
  // budget − spent, floored at 0 so over-recognition never shows negative.
  const remainingPaise =
    budgetPaise === null
      ? null
      : budgetPaise - stats.totalCostPaise > 0n
        ? budgetPaise - stats.totalCostPaise
        : 0n;

  return (
    <ConsoleShell
      active="/studies"
      title={study.name}
      sub={`${study.mode === "experiment" ? "experiment" : "data collection"} · ${rupees(study.pricePaise)}/completion`}
      actions={
        <>
          {/* Operator lock state + toggle (close/re-open to new participants). A
              locked study is hidden from the feed + startTask refuses new attempts;
              existing completions/payouts are untouched. Reversible. */}
          <span className="chip" data-testid="study-lock-state">
            {study.lockedAt ? "🔒 Locked" : "Open"}
          </span>
          <StudyLockActions
            studyId={study.id}
            locked={Boolean(study.lockedAt)}
          />
          {/* Export hand-off (build #9 panel CSV + senu.export.v1 envelope).
              One button + a format picker; operator-gated by the same session as
              this page. JSON envelope is offered only when a behavior schema is
              bound to the study (else the endpoint 409s). */}
          <ExportControls
            studyId={study.id}
            hasBehaviorSchema={Boolean(
              study.behaviorSchemaId &&
                getBehaviorSchema(study.behaviorSchemaId),
            )}
          />
          <a href="/studies" className="btn">
            ← Studies
          </a>
        </>
      }
    >
      <div className="kpi-strip">
        <div className="kpi">
          <div className="k">
            Filled{" "}
            {stats.full && (
              <span className="s-failed" data-testid="study-full-badge">
                FULL
              </span>
            )}
          </div>
          <div className="v tnum">
            {capped
              ? `${stats.filled} / ${stats.targetCompletions}`
              : `${stats.filled}`}
            {!capped && (
              <span style={{ color: "var(--senu-ink-faint)" }}> · uncapped</span>
            )}
          </div>
        </div>
        {capped && (
          <>
            <div className="kpi">
              <div className="k">Budget</div>
              {/* business money → INK */}
              <div className="v tnum">{rupees(budgetPaise)}</div>
            </div>
            <div className="kpi">
              <div className="k">Budget remaining</div>
              <div className="v tnum">{rupees(remainingPaise)}</div>
            </div>
          </>
        )}
        <div className="kpi">
          <div className="k">Completions</div>
          <div className="v tnum">{stats.completions}</div>
        </div>
        <div className="kpi">
          <div className="k">Total cost</div>
          {/* business money → INK */}
          <div className="v tnum">{rupees(stats.totalCostPaise)}</div>
        </div>
        <div className="kpi">
          <div className="k">Paid out</div>
          {/* confirmed participant money → payout-green */}
          <div className="v tnum paid">{rupees(stats.totalPaidPaise)}</div>
        </div>
        <div className="kpi">
          <div className="k">Outstanding liability</div>
          <div
            className={
              "v tnum" + (stats.outstandingLiabilityPaise > 0n ? " warn" : "")
            }
          >
            {rupees(stats.outstandingLiabilityPaise)}
          </div>
        </div>
      </div>

      <div className="section-label">Payouts by state</div>
      {stats.payoutsByState.length === 0 ? (
        <div className="empty">No payouts for this study yet.</div>
      ) : (
        <div className="t-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>state</th>
                <th className="num">count</th>
                <th className="num">amount</th>
              </tr>
            </thead>
            <tbody>
              {stats.payoutsByState.map((p) => (
                <tr key={p.state}>
                  <td>
                    <StatusPill state={p.state} />
                  </td>
                  <td className="num">{p.count}</td>
                  <td className="num">
                    {/* paid is the only payout-green row */}
                    <span className={p.state === "paid" ? "s-paid" : ""}>
                      {rupees(p.amountPaise)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="section-label">Configuration</div>
      {/* Edit form + delete-if-empty (#68), integrity-gated on the live
          completion count. With ≥1 completion the frozen inputs disable and the
          cap goes raise-only; with 0 the study is fully editable AND deletable.
          The hmac secret ref is read-only (never edited from the console). */}
      <StudyEditActions
        study={{
          id: study.id,
          name: study.name,
          title: study.title,
          mode: study.mode,
          taskUrl: study.taskUrl,
          pricePaise: study.pricePaise.toString(),
          bonusPaise: study.bonusPaise.toString(),
          armField: study.armField,
          armValues: study.armValues,
          minTimeS: study.minTimeS,
          targetCompletions: study.targetCompletions,
        }}
        completions={stats.completions}
        liveAttempts={stats.liveIssued}
      />
      <div className="t-wrap" style={{ marginTop: 12 }}>
        <table className="t">
          <tbody>
            <tr>
              <th style={{ width: 180 }}>hmac secret ref</th>
              <td>{study.hmacSecretRef}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </ConsoleShell>
  );
}
