import { getAdmissionSettings, getWaitlist } from "@senu/core";
import { requireOperator } from "../../lib/auth";
import { adminAdmissionStore } from "../../lib/stores";
import { ConsoleShell } from "../../components/ConsoleShell";
import {
  AdmissionSettingsControls,
  AdmitButton,
} from "../../components/AdmissionControls";
import { clock, isoDate } from "../../lib/format";

// Waitlist + admission control (issue #42). The operator sees the live cap +
// auto-admit toggle, the count of waitlisted participants, and the FIFO list
// (masked phone / college / signup / position) with a per-row Admit button.
// ONBOARDING ADMISSION ONLY — never payment. Operator-gated.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export default async function WaitlistPage() {
  await requireOperator();
  const deps = { store: adminAdmissionStore() };
  const [settings, waitlist] = await Promise.all([
    getAdmissionSettings(deps),
    getWaitlist(deps),
  ]);

  return (
    <ConsoleShell
      active="/waitlist"
      title="Waitlist"
      sub={`${waitlist.count} waiting`}
    >
      <div className="note">
        Admission is gated by the <strong>cap</strong> while{" "}
        <strong>auto-admit</strong> is OFF (concierge mode): over-cap signups land
        on this waitlist and you admit them one at a time. Turning auto-admit ON
        (scale mode) admits new signups directly AND drains the whole waitlist.
        This governs onboarding admission only — never payment.
      </div>

      <AdmissionSettingsControls
        cap={settings.participantCap}
        autoAdmit={settings.autoAdmitEnabled}
      />

      {waitlist.count === 0 ? (
        <div className="empty">
          No one is waiting. New signups are being admitted directly
          {settings.autoAdmitEnabled ? " (auto-admit is ON)" : ""}.
        </div>
      ) : (
        <div className="t-wrap">
          <table className="t">
            <thead>
              <tr>
                <th className="num">#</th>
                <th>phone (masked)</th>
                <th>college</th>
                <th>type</th>
                <th>city</th>
                <th>signed up</th>
                <th>actions</th>
              </tr>
            </thead>
            <tbody>
              {waitlist.rows.map((r) => (
                <tr key={r.participantId}>
                  <td className="num mono">{r.position}</td>
                  <td className="mono" style={{ color: "var(--senu-ink-faint)" }}>
                    {r.maskedPhone}
                  </td>
                  <td className="disp">{r.college ?? "—"}</td>
                  <td>{r.collegeType ?? "—"}</td>
                  <td>{r.city ?? "—"}</td>
                  <td style={{ color: "var(--senu-ink-faint)" }}>
                    {isoDate(r.createdAt)} {clock(r.createdAt)}
                  </td>
                  <td>
                    <AdmitButton participantId={r.participantId} />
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
