import type { FraudKind } from "@senu/core";
import { requireOperator } from "../../lib/auth";
import { operatorRepo } from "../../lib/stores";
import { ConsoleShell } from "../../components/ConsoleShell";
import { clock, isoDate } from "../../lib/format";

// Fraud / quality queue (build #5, #11 surface): fraud_flags joined to attempt +
// study — too_fast / attention_fail / device_dup / phone_dup / vpa_dup /
// velocity. The device-dup manual-review surface. Read-only. Operator-gated.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KIND_LABEL: Record<FraudKind, { label: string; cls: string; icon: string }> = {
  too_fast: { label: "too-fast", cls: "flag", icon: "⚡" },
  attention_fail: { label: "failed-attn", cls: "flag", icon: "⚑" },
  device_dup: { label: "dup-device", cls: "dup", icon: "⊘" },
  phone_dup: { label: "dup-phone", cls: "dup", icon: "⊘" },
  vpa_dup: { label: "dup-vpa", cls: "dup", icon: "⊘" },
  velocity: { label: "velocity", cls: "flag", icon: "≋" },
};

export default async function FraudPage() {
  await requireOperator();
  const flags = await operatorRepo().listFraudFlags(200);

  const counts = new Map<FraudKind, number>();
  for (const f of flags) counts.set(f.kind, (counts.get(f.kind) ?? 0) + 1);

  return (
    <ConsoleShell
      active="/fraud"
      title="Fraud / quality"
      sub={`${flags.length} flags · review queue`}
    >
      <div className="kpi-strip">
        {(Object.keys(KIND_LABEL) as FraudKind[]).map((k) => (
          <div className="kpi" key={k}>
            <div className="k">{KIND_LABEL[k].label}</div>
            <div className="v tnum">{counts.get(k) ?? 0}</div>
          </div>
        ))}
      </div>

      <div className="note">
        Cash-grade fraud baseline (ARCHITECTURE.md #8). <code>device_dup</code> is
        the manual-review surface (#11). Read-only.
      </div>

      {flags.length === 0 ? (
        <div className="empty">No fraud / quality flags. Clean.</div>
      ) : (
        <div className="t-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>flag</th>
                <th>study</th>
                <th>attempt token</th>
                <th>flagged</th>
                <th>date</th>
              </tr>
            </thead>
            <tbody>
              {flags.map((f) => {
                const meta = KIND_LABEL[f.kind];
                return (
                  <tr key={f.id}>
                    <td>
                      <span className={"chip " + meta.cls}>
                        {meta.icon} {meta.label}
                      </span>
                    </td>
                    <td className="disp">{f.studyName}</td>
                    <td style={{ color: "var(--senu-ink-faint)" }}>
                      {f.attemptToken.slice(0, 14)}…
                    </td>
                    <td>{clock(f.createdAt)}</td>
                    <td>{isoDate(f.createdAt)}</td>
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
