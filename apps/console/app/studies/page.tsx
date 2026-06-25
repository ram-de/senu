import { requireOperator } from "../../lib/auth";
import { operatorRepo } from "../../lib/stores";
import { ConsoleShell } from "../../components/ConsoleShell";
import { rupees } from "../../lib/format";

// Studies list (build #5, DESIGN §6/§7.1). name/title/mode/arms/price/min-time/
// hmac-ref. Operator-gated.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function StudiesPage() {
  await requireOperator();
  const studies = await operatorRepo().listStudies();

  return (
    <ConsoleShell
      active="/studies"
      title="Studies"
      sub={`${studies.length} total`}
      actions={
        <a href="/studies/new" className="btn btn-primary">
          <span className="arrow" style={{ fontSize: 14, lineHeight: 0 }}>
            +
          </span>{" "}
          New study
        </a>
      }
    >
      {studies.length === 0 ? (
        <div className="empty">
          No studies yet. Create the first one — it inserts the study + the shared
          Phase-1 ledger accounts.
        </div>
      ) : (
        <div className="t-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>name / title</th>
                <th>mode</th>
                <th>arms</th>
                <th className="num">price</th>
                <th className="num">target</th>
                <th className="num">min-time</th>
                <th>hmac ref</th>
                <th className="num">edit</th>
              </tr>
            </thead>
            <tbody>
              {studies.map((s) => (
                <tr key={s.id}>
                  <td>
                    <a href={`/studies/${s.id}`} className="row-link">
                      <span className="disp">{s.name}</span>
                      {s.title !== s.name && (
                        <span style={{ color: "var(--senu-ink-faint)" }}>
                          {" "}
                          · {s.title}
                        </span>
                      )}
                    </a>
                    {s.lockedAt && (
                      <span
                        className="chip"
                        data-testid="study-locked-badge"
                        style={{ marginLeft: 8 }}
                      >
                        🔒 locked
                      </span>
                    )}
                  </td>
                  <td>{s.mode === "experiment" ? "experiment" : "data collection"}</td>
                  <td>
                    {s.mode === "experiment"
                      ? (s.armValues ?? []).join(" / ") || "—"
                      : "—"}
                  </td>
                  <td className="num">{rupees(s.pricePaise)}</td>
                  <td className="num">{s.targetCompletions ?? "—"}</td>
                  <td className="num">{s.minTimeS}s</td>
                  <td style={{ color: "var(--senu-ink-faint)" }}>
                    {s.hmacSecretRef}
                  </td>
                  <td className="num">
                    <a href={`/studies/${s.id}`} className="row-action">
                      edit →
                    </a>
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
