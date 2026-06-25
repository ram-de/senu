"use client";
import { useCallback, useEffect, useState } from "react";
import type { StringKey } from "../lib/i18n";
import { TaskRunner } from "./TaskRunner";
import { PayoutSeal } from "./PayoutSeal";
import { ThemeToggle } from "./ThemeToggle";
import {
  BackIcon,
  ClockIcon,
  EarnNavIcon,
  PassbookNavIcon,
  SealCheckIcon,
  VerifiedHumanIcon,
  YouNavIcon,
} from "./icons";

/**
 * The real participant play loop (DESIGN §6 / §8.1 / flow §8). Replaces the
 * build-#2 home placeholder. Screens:
 *
 *   tasks (list)  → brief → runner (in-app overlay) → checking → seal → earnings
 *
 * All money data comes from the server (/api/tasks/list, /api/earnings,
 * /api/tasks/status). The seal confirms EARNED + "money on its way"; payout-green
 * is reserved for confirmed `paid` money only (§9) — enforced by the `confirmed`
 * flag the API returns, never re-derived here.
 */

export interface Task {
  studyId: string;
  title: string;
  pricePaise: number;
  rewardFormatted: string;
  /** Effort-bonus in paise; 0 ⇒ no bonus. Shown up front (founder ask). */
  bonusPaise: number;
  /** Formatted ₹ bonus, or null when the study has none. Marigold, never §9-green. */
  bonusFormatted: string | null;
  /**
   * #129 — variable-payout (Beat the Clock) RANGE. `true` ⇒ the ₹ a participant
   * earns varies with play; the card/brief/wrapper show the floor→cap range instead
   * of a flat reward. `false`/absent ⇒ a FLAT study (base ± fixed bonus), rendered
   * exactly as before. DISPLAY ONLY — the server (#113) is the sole payout authority.
   */
  variablePayout?: boolean;
  /** Formatted guaranteed floor (= rewardFormatted) for a variable-payout study. */
  rewardMinFormatted?: string | null;
  /** Formatted hard cap for a variable-payout study; null for a flat study. */
  rewardMaxFormatted?: string | null;
  minTimeS: number;
  approxMinutes: number;
  /** Budget full → greyed card, can't be started (build: study budget cap). */
  full: boolean;
}

export interface EarningEntry {
  completionId: string;
  studyTitle: string;
  amountFormatted: string;
  verifiedAt: string;
  payoutState: string | null;
  confirmed: boolean;
  utr: string | null;
  // Build #7: the effort-bonus leg. `confirmed` is payout-green eligible ONLY
  // when the bonus settled (§9); `held` = pending operator review (shown in ink).
  bonus: {
    amountFormatted: string;
    payoutState: string | null;
    confirmed: boolean;
    held: boolean;
    // The bonus leg's own UPI reference — present once the bonus settles. Shown
    // on the confirmed bonus row so the passbook legend's "confirmed rows carry a
    // UTR" promise holds for the bonus leg too (it carries one, like the base).
    utr: string | null;
  } | null;
}

interface StartedTask {
  task: Task;
  token: string;
  launchUrl: string;
}

type Tab = "tasks" | "earnings" | "profile";

/** The privacy-safe profile shape the /api/profile route returns (no hashes). */
export interface ProfileData {
  college: string | null;
  collegeType: string | null;
  year: number | null;
  city: string | null;
  lang: string | null;
  trustTier: string | null;
  admissionStatus: "admitted" | "waitlisted";
  alertsOptIn: boolean;
  createdAt: string;
}
type Mode =
  | { kind: "list" }
  | { kind: "brief"; task: Task }
  | { kind: "running"; started: StartedTask }
  | { kind: "checking"; started: StartedTask }
  | {
      kind: "seal";
      /** The REAL task title — shown as an honest receipt row on the seal (§8.1). */
      taskTitle: string;
      amountFormatted: string;
      confirmed: boolean;
    };

export function TaskApp({
  tr,
  name,
}: {
  tr: (k: StringKey) => string;
  name: string;
}) {
  const [tab, setTab] = useState<Tab>("tasks");
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [earnings, setEarnings] = useState<{
    totalEarnedFormatted: string;
    totalConfirmedFormatted: string;
    entries: EarningEntry[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  // A calm, transient notice (e.g. a study filled up between list-load and start).
  const [notice, setNotice] = useState<StringKey | null>(null);

  const loadTasks = useCallback(async () => {
    try {
      const res = await fetch("/api/tasks/list");
      const data = await res.json();
      if (data.ok) setTasks(data.tasks as Task[]);
      else setTasks([]);
    } catch {
      setTasks([]);
    }
  }, []);

  const loadEarnings = useCallback(async () => {
    try {
      const res = await fetch("/api/earnings");
      const data = await res.json();
      if (data.ok) setEarnings(data);
    } catch {
      /* leave prior state */
    }
  }, []);

  useEffect(() => {
    void loadTasks();
    void loadEarnings();
  }, [loadTasks, loadEarnings]);

  async function start(task: Task) {
    // A full study is never startable — guard the client too (the card is greyed,
    // but a stale tap shouldn't even hit the server).
    if (task.full) {
      setNotice("task_full_msg");
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/tasks/${task.studyId}/start`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        // The study filled up between list-load and start (race) → calm "full"
        // message; any other refusal (already completed / no session) just
        // refreshes the list. Either way we never strand the participant.
        if (data.reason === "study_full") setNotice("task_full_msg");
        await loadTasks();
        setMode({ kind: "list" });
        return;
      }
      setMode({
        kind: "running",
        started: {
          task,
          token: data.token as string,
          launchUrl: data.launchUrl as string,
        },
      });
    } finally {
      setBusy(false);
    }
  }

  // The runner returns → poll status until a completion resolves (DESIGN §8.1).
  async function onReturn(started: StartedTask) {
    setMode({ kind: "checking", started });
    const resolved = await pollStatus(started.token);
    if (resolved?.completed) {
      await loadTasks();
      await loadEarnings();
      setMode({
        kind: "seal",
        // The participant's REAL task title — the one receipt row we can fill
        // honestly besides the amount (the VPA / UTR are not in scope, §8.1).
        taskTitle: started.task.title,
        amountFormatted: resolved.amountFormatted ?? started.task.rewardFormatted,
        confirmed: Boolean(resolved.confirmed),
      });
    } else {
      // No completion resolved within the poll window (closed early, or the task
      // host's signed webhook hasn't landed — e.g. a task that can't embed, or no
      // backend locally). The attempt is still LIVE, so the spot is saved: surface
      // a calm notice instead of a silent bounce, and return to the list,
      // resumable. (Pre-hardening this dropped to the list with no word, which
      // read as a dead-end.)
      setNotice("completion_pending_msg");
      setTab("tasks");
      setMode({ kind: "list" });
    }
  }

  // DEV-ONLY: stand in for the task-host completion webhook on the local path
  // (the external task blocks framing and has no local backend). POST the
  // simulated signed completion, then run the normal return/poll so the loop
  // closes exactly as it would in production. Works against the DB-backed or the
  // in-memory store; the route 404s only in prod. We DON'T swallow a failure —
  // a silent bounce back to the list (the old behaviour) is exactly what made a
  // misconfigured simulator impossible to diagnose.
  async function onDevComplete(started: StartedTask) {
    try {
      const res = await fetch("/api/dev/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: started.token }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          reason?: string;
        };
        const reason = data.reason ?? String(res.status);
        console.error("[dev/complete] failed:", reason);
        // Dev-only diagnostic — surface it so the simulator never fails silently.
        window.alert(`Dev completion failed: ${reason}`);
        setMode({ kind: "list" });
        return;
      }
    } catch (err) {
      console.error("[dev/complete] request error:", err);
      window.alert("Dev completion request failed (see console).");
      setMode({ kind: "list" });
      return;
    }
    await onReturn(started);
  }

  // ---- render ----------------------------------------------------------

  if (mode.kind === "running") {
    return (
      <TaskRunner
        tr={tr}
        title={mode.started.task.title}
        reward={mode.started.task.rewardFormatted}
        // #129 — for a variable-payout (Beat the Clock) study, hand the wrapper the
        // floor (= reward) + cap so the chip + footer communicate the RANGE/upside
        // instead of a flat ₹20. Absent for a flat study (wrapper unchanged).
        variablePayout={mode.started.task.variablePayout}
        rewardMaxFormatted={mode.started.task.rewardMaxFormatted ?? undefined}
        launchUrl={mode.started.launchUrl}
        // The minimum-duration effort floor is the natural fallback un-lock for the
        // finish CTA (#103): a participant can't legitimately finish before it, and
        // it guarantees the CTA never soft-locks even if the task never postMessages.
        readyAfterMs={mode.started.task.minTimeS * 1000}
        onClose={() => setMode({ kind: "list" })}
        onFinished={() => onReturn(mode.started)}
        onDevComplete={() => onDevComplete(mode.started)}
      />
    );
  }

  if (mode.kind === "checking") {
    return (
      <main className="screen" data-screen="checking">
        <div className="checking">
          <div className="checking-spinner" aria-hidden />
          <div className="checking-title">{tr("checking_title")}</div>
          <div className="checking-sub">{tr("checking_sub")}</div>
        </div>
      </main>
    );
  }

  if (mode.kind === "seal") {
    return (
      <PayoutSeal
        tr={tr}
        taskTitle={mode.taskTitle}
        amountFormatted={mode.amountFormatted}
        confirmed={mode.confirmed}
        onContinue={() => {
          setTab("earnings");
          setMode({ kind: "list" });
        }}
      />
    );
  }

  if (mode.kind === "brief") {
    return (
      <TaskBrief
        tr={tr}
        task={mode.task}
        busy={busy}
        onBack={() => setMode({ kind: "list" })}
        onStart={() => start(mode.task)}
      />
    );
  }

  // mode.kind === "list" → Tasks, Earnings, or Profile tab
  return (
    <main className="screen" data-screen={tab}>
      {tab === "tasks" ? (
        <TasksList
          tr={tr}
          name={name}
          tasks={tasks}
          earnings={earnings}
          notice={notice}
          onOpen={(task) => {
            setNotice(null);
            if (task.full) setNotice("task_full_msg");
            else setMode({ kind: "brief", task });
          }}
        />
      ) : tab === "earnings" ? (
        <EarningsScreen tr={tr} name={name} earnings={earnings} />
      ) : (
        <ProfileScreen tr={tr} />
      )}
      <BottomNav tr={tr} tab={tab} onTab={setTab} />
    </main>
  );
}

// ---------------------------------------------------------------------------

function TasksList({
  tr,
  name,
  tasks,
  earnings,
  notice,
  onOpen,
}: {
  tr: (k: StringKey) => string;
  name: string;
  tasks: Task[] | null;
  earnings: {
    totalEarnedFormatted: string;
    totalConfirmedFormatted: string;
    entries: EarningEntry[];
  } | null;
  notice: StringKey | null;
  onOpen: (t: Task) => void;
}) {
  // "N ready" counts the startable (non-full) opportunities — once data lands.
  const readyCount =
    tasks === null ? null : tasks.filter((t) => !t.full).length;
  return (
    <>
      {/* Feed header (mock 02): the participant's standing — confirmed/paid money
          in payout-green (the screen's ONE legit green, §9: it IS landed ₹), an
          honest "earned" total beside it in ink, a UPI-ready line, and the
          Verified-Human credential chip in verified-blue. */}
      <div className="app-pad fhead" style={{ paddingBottom: 8 }}>
        <div className="halo" aria-hidden />
        <div className="fhead-money">
          <div className="cap">{tr("feed_paid_label")}</div>
          {/* Payout-green ONLY — this is confirmed, landed money (§9). */}
          <div className="big" data-testid="feed-paid-total">
            {earnings?.totalConfirmedFormatted ?? "₹0"}
          </div>
          <div className="upi">
            <span className="dot" aria-hidden />
            {tr("feed_upi_ready")}
          </div>
          {/* Total EARNED beside it in INK (earned ≠ confirmed paid, §9). */}
          {earnings && (
            <div className="fhead-earned">
              {tr("feed_earned_label")} {earnings.totalEarnedFormatted}
            </div>
          )}
          {name && <div className="fhead-name">{name}</div>}
        </div>
        <span className="vchip" data-testid="verified-human-chip">
          <VerifiedHumanIcon /> {tr("feed_verified_human")}
        </span>
      </div>

      <div className="scroll app-pad grow" style={{ paddingTop: 4 }}>
        {notice && (
          <div className="empty-card" role="status" data-testid="task-notice">
            {tr(notice)}
          </div>
        )}
        {readyCount !== null && tasks && tasks.length > 0 && (
          <div className="h-sec" data-testid="feed-section">
            {tr("feed_section_paid")} · {readyCount} {tr("feed_section_ready")}
          </div>
        )}
        {tasks === null ? (
          // Skeleton-first (low-network law, §4) — meaningful layout before data.
          <>
            <div className="task-card-sk" />
            <div className="task-card-sk" />
          </>
        ) : tasks.length === 0 ? (
          <div className="empty-card">{tr("tasks_empty")}</div>
        ) : (
          tasks.map((t) => (
            <button
              key={t.studyId}
              // A full study is greyed + non-interactive — disabled so a student
              // can't start it (build: study budget cap). Reward chip stays
              // marigold; no payout-green on these chips (§9). `.hi` marigold edge
              // marks a high-value card (one carrying a bonus), per mock 02.
              className={`task-card task${
                (t.bonusFormatted || t.variablePayout) && !t.full ? " hi" : ""
              }${t.full ? " is-full" : ""}`}
              onClick={() => onOpen(t)}
              disabled={t.full}
              aria-disabled={t.full}
              data-testid="task-card"
              data-full={t.full ? "true" : undefined}
              style={t.full ? { opacity: 0.55 } : undefined}
            >
              {/* Icon chip — maroon-on-wash square, mock's .chip-ico. */}
              <span className="chip-ico" aria-hidden>
                <ClockIcon color="var(--senu-primary)" size={18} />
              </span>
              <div className="task-body">
                <div className="task-title ttl">{t.title}</div>
                {/* The Task type carries no Tamil subtitle field, so we omit the
                    `.ta` line rather than invent one (mock shows a Tamil gloss). */}
                <div className="task-meta trow">
                  {t.full ? (
                    <span className="pill pill-time" data-testid="full-chip">
                      {tr("task_full")}
                    </span>
                  ) : (
                    <>
                      {/* "Pays instantly" is a PROMISE, not landed money — ink/muted,
                          NEVER payout-green (§9). Keeps the ⚡ glyph from the mock. */}
                      <span className="pill pill-time">
                        ⚡ {tr("feed_pays_instantly")}
                      </span>
                      <span className="pill pill-time">
                        <ClockIcon /> ~{t.approxMinutes} {tr("task_time_min")}
                      </span>
                    </>
                  )}
                </div>
              </div>
              {/* Payout block — marigold ink (future/potential, never §9-green).
                  FLAT study: base reward big + "+₹X bonus" / "base" sub-line
                  (unchanged, byte-identical). VARIABLE-PAYOUT study (#129, Beat
                  the Clock): a "₹20–₹60" RANGE + a "guaranteed ₹20 · up to ₹60"
                  sub-label, so the upside is visible and it never reads as a flat
                  low gig. The floor (rewardFormatted) is guaranteed; the cap is
                  the hard cap the server clamps to (#113). */}
              {!t.full &&
                (t.variablePayout && t.rewardMaxFormatted ? (
                  <div className="task-pay pay">
                    <span className="task-pay-amt" data-testid="reward-range-chip">
                      {t.rewardFormatted}–{t.rewardMaxFormatted}
                    </span>
                    <small data-testid="reward-range-sub">
                      {tr("feed_pay_range_sub")
                        .replace("{min}", t.rewardMinFormatted ?? t.rewardFormatted)
                        .replace("{max}", t.rewardMaxFormatted)}
                    </small>
                  </div>
                ) : (
                  <div className="task-pay pay">
                    <span className="task-pay-amt" data-testid="reward-chip">
                      {t.rewardFormatted}
                    </span>
                    <small data-testid={t.bonusFormatted ? "bonus-chip" : undefined}>
                      {t.bonusFormatted
                        ? `+${t.bonusFormatted} ${tr("feed_pay_bonus")}`
                        : tr("feed_pay_base")}
                    </small>
                  </div>
                ))}
            </button>
          ))
        )}
      </div>
    </>
  );
}

function TaskBrief({
  tr,
  task,
  busy,
  onBack,
  onStart,
}: {
  tr: (k: StringKey) => string;
  task: Task;
  busy: boolean;
  onBack: () => void;
  onStart: () => void;
}) {
  return (
    <main className="screen" data-screen="brief">
      <div className="brief-head">
        <button className="brief-back" onClick={onBack}>
          <BackIcon /> {tr("brief_back")}
        </button>
        <div className="task-title" style={{ fontSize: 19, marginTop: 12 }}>
          {task.title}
        </div>
      </div>
      <div className="app-pad scroll grow" style={{ paddingTop: 14 }}>
        <div className="brief-earn">
          {/* #129 — a variable-payout (Beat the Clock) study labels this as the
              GUARANTEED floor and shows the ₹X–₹Y range, with an "up to ₹Y" hint
              below, so the upside is salient before play. A flat study renders the
              base reward exactly as before. Marigold ink, never §9-green. */}
          {task.variablePayout && task.rewardMaxFormatted ? (
            <span className="k">{tr("brief_earn_label_range")}</span>
          ) : (
            <span className="k">{tr("brief_earn_label")}</span>
          )}
          <span
            className="v"
            // Test hook ONLY on the variable-payout path — a flat brief's earn DOM
            // stays byte-identical to before (#129 guardrail).
            data-testid={
              task.variablePayout && task.rewardMaxFormatted
                ? "brief-earn-amt"
                : undefined
            }
          >
            {task.variablePayout && task.rewardMaxFormatted
              ? `${task.rewardFormatted}–${task.rewardMaxFormatted}`
              : task.rewardFormatted}
          </span>
        </div>
        {task.variablePayout && task.rewardMaxFormatted && (
          <p className="brief-earn-hint" data-testid="brief-earn-hint">
            {tr("brief_earn_range_hint").replace("{max}", task.rewardMaxFormatted)}
          </p>
        )}
        {/* PROMINENT effort-bonus block (founder ask): a student must see WHAT the
            bonus is and HOW to earn it before playing — never a footnote. The
            "how" describes genuine, controllable behaviours; it deliberately does
            NOT mention attention checks (those are covert — naming them defeats
            them). Marigold accent only, never payout-green (§9). */}
        {task.bonusFormatted && (
          <div className="brief-bonus" data-testid="brief-bonus">
            <div className="brief-bonus-head">
              <span className="brief-bonus-label">{tr("brief_bonus_label")}</span>
              <span className="brief-bonus-amt">+{task.bonusFormatted}</span>
            </div>
            <p className="brief-bonus-what">{tr("brief_bonus_what")}</p>
            <div className="brief-bonus-how-label">{tr("brief_bonus_how_label")}</div>
            <ul className="brief-bonus-how">
              <li>{tr("brief_bonus_how_1")}</li>
              <li>{tr("brief_bonus_how_2")}</li>
              <li>{tr("brief_bonus_how_3")}</li>
            </ul>
          </div>
        )}
        <div className="brief-steps">
          {[tr("brief_step_1"), tr("brief_step_2"), tr("brief_step_3")].map(
            (s, i) => (
              <div className="brief-step" key={i}>
                <span className="n">{i + 1}</span>
                <span>{s}</span>
              </div>
            ),
          )}
        </div>
      </div>
      <div className="app-pad" style={{ borderTop: "1px solid var(--senu-hairline)" }}>
        <button className="btn btn-primary" disabled={busy} onClick={onStart}>
          {busy ? tr("loading") : `${tr("brief_start_cta")} · ~${task.approxMinutes} ${tr("task_time_min")}`}
        </button>
      </div>
    </main>
  );
}

/**
 * PR6 "Verified-Human Passbook" (mock 05, the pride screen). Enriches the §9-
 * disciplined passbook with a Verified-Human credential card, a total-paid
 * block, per-row UTRs, and a colour legend — ABOVE the existing tape.
 *
 * DATA HONESTY (money/identity surface — never fabricate, §9):
 *   • Name + initials come from the REAL `name` prop; empty → no name, no
 *     initials, no invented "Priya Murugan".
 *   • "since <date>" only appears when the REAL member-since date loads from
 *     /api/profile (the same `createdAt` ProfileScreen reads). It is OMITTED
 *     rather than guessed — no "Mar 2026" placeholder.
 *   • Pride "earned" figure = totalEarned (incl. in-flight) in INK/maroon —
 *     earned ≠ landed, so NEVER payout-green.
 *   • "Total · all paid to your UPI" = totalConfirmed (only money that landed)
 *     in payout-green. The two figures MAY differ — that is honest.
 *   • Row UTRs are the REAL `utr`; pending rows have none → "quality review".
 */
function EarningsScreen({
  tr,
  name,
  earnings,
}: {
  tr: (k: StringKey) => string;
  name: string;
  earnings: {
    totalEarnedFormatted: string;
    totalConfirmedFormatted: string;
    entries: EarningEntry[];
  } | null;
}) {
  const entries = earnings?.entries ?? [];
  // Build #7: base + bonus are independent payout legs — a bonus can settle
  // before its base. The confirmed-money bar reflects EITHER leg being paid, so
  // it never hides real confirmed money (which `totalConfirmedFormatted` counts).
  const hasConfirmed = entries.some((e) => e.confirmed || e.bonus?.confirmed);

  // The REAL member-since date for the credential card. We fetch the same
  // /api/profile `createdAt` ProfileScreen uses; if it never lands we render the
  // credential WITHOUT a "since" clause rather than fabricate one (§9 honesty).
  const [since, setSince] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/profile");
        const data = await res.json();
        if (alive && data.ok && data.profile?.createdAt) {
          setSince(formatSinceShort(data.profile.createdAt as string));
        }
      } catch {
        /* leave `since` null → omit the clause, never guess */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const trimmedName = name.trim();
  const initials = deriveInitials(trimmedName);

  return (
    <>
      <div className="app-pad" style={{ paddingBottom: 6 }}>
        <div className="h-title" style={{ fontSize: 20 }}>
          {tr("earnings_title")}
        </div>
      </div>
      <div className="app-pad scroll grow" style={{ paddingTop: 6 }}>
        {/* ---- Verified-Human credential card (mock .card.cred) -------------
            A subtle verified-blue scan sheen (subtle + reduced-motion-safe),
            an initials seal, the participant's REAL name, the Verified-Human
            credential line (verified-blue, the one correct blue, §9), and the
            pride sentence with the EARNED figure in INK/maroon (never green). */}
        <div className="cred" data-testid="cred-card">
          <span className="cred-scan" aria-hidden />
          <div className="cred-top">
            {initials && (
              <span className="cred-seal" aria-hidden>
                {initials}
              </span>
            )}
            <div>
              {trimmedName && (
                <div className="cred-nm" data-testid="cred-name">
                  {trimmedName}
                </div>
              )}
              <div className="cred-vf" data-testid="cred-verified">
                <VerifiedHumanIcon />
                {tr("earnings_verified_human")}
                {since ? ` · ${tr("earnings_since")} ${since}` : ""}
              </div>
            </div>
          </div>
          {/* Pride sentence (bilingual). The earned amount is rendered in INK/
              maroon via <b className="cred-earned"> — earned ≠ landed (§9). */}
          <div className="cred-pride" data-testid="cred-pride">
            {/* ?? "₹0" so a still-loading / failed /api/earnings never renders the
                pride sentence with a dangling empty amount (matches the prior
                total block's ₹0 fallback). */}
            {renderPride(
              tr("earnings_pride"),
              earnings?.totalEarnedFormatted ?? "₹0",
              "cred-earned",
            )}
            <span className="cred-pride-ta">
              {renderPride(
                tr("earnings_pride_ta"),
                earnings?.totalEarnedFormatted ?? "₹0",
              )}
            </span>
          </div>
        </div>

        {/* ---- Total · all paid to your UPI (mock .total) ------------------
            ONLY confirmed/landed money → payout-green is honest here (§9). */}
        <div className="passbook-paid" data-testid="passbook-paid">
          <div className="k">{tr("earnings_total_paid")}</div>
          <div className="v">{earnings?.totalConfirmedFormatted ?? "₹0"}</div>
        </div>

        <div className="h-sec">{tr("earnings_passbook")}</div>

        {entries.length === 0 ? (
          <div className="empty-card" style={{ marginLeft: 0, marginRight: 0 }}>
            {tr("earnings_empty")}
          </div>
        ) : (
          <div className="tape">
            {entries.map((e) => (
              <div key={e.completionId}>
                <div className="tape-row" data-testid="tape-row">
                  <span
                    className={`tape-seal${e.confirmed ? "" : " pending"}`}
                    aria-hidden
                  >
                    {/* Green seal ONLY on confirmed paid money (§9). */}
                    {e.confirmed ? <SealCheckIcon /> : <span className="dot" />}
                  </span>
                  <div className="meta">
                    <div className="t">{e.studyTitle}</div>
                    {/* Meta line (mock .rm): date · UTR · landed for CONFIRMED
                        rows (the real `utr` the data carries — verifiable); for
                        in-flight rows, HONEST status by state — "quality review"
                        ONLY when genuinely held for review, "on its way" for a
                        released payout still settling (never mislabel en-route
                        money as under-review). No UTR until it lands (§9). */}
                    <div className="d">
                      {e.confirmed
                        ? `${formatWhen(e.verifiedAt)}${
                            e.utr
                              ? ` · ${tr("earnings_row_utr")} ${e.utr}`
                              : ""
                          } · ${tr("earnings_row_landed")}`
                        : e.payoutState === "held"
                          ? `${formatWhen(e.verifiedAt)} · ${tr("earnings_row_review")}`
                          : `${formatWhen(e.verifiedAt)} · ${tr("earnings_on_its_way")}`}
                    </div>
                  </div>
                  {/* Amount: payout-green only when confirmed; muted ink otherwise. */}
                  <div className={`amt${e.confirmed ? "" : " pending"}`}>
                    +{e.amountFormatted}
                  </div>
                </div>
                {/* Build #7: the effort-bonus leg, shown HONESTLY beneath the base.
                    A held bonus reads "pending review"; a released-but-unpaid bonus
                    reads "bonus on its way". Bonus rupees go payout-green ONLY when
                    the bonus itself settles (`confirmed`, §9) — never before. */}
                {e.bonus && (
                  <div
                    className="tape-row bonus-row"
                    data-testid="tape-bonus-row"
                    data-confirmed={e.bonus.confirmed}
                  >
                    <span
                      className={`tape-seal${e.bonus.confirmed ? "" : " pending"}`}
                      aria-hidden
                    >
                      {/* Green seal ONLY once the bonus itself settles (§9);
                          ink dot while held / on its way. */}
                      {e.bonus.confirmed ? (
                        <SealCheckIcon />
                      ) : (
                        <span className="dot" />
                      )}
                    </span>
                    <div className="meta">
                      <div className="t">{tr("earnings_bonus")}</div>
                      <div className="d">
                        {e.bonus.confirmed
                          ? `${tr("earnings_available")}${
                              e.bonus.utr
                                ? ` · ${tr("earnings_row_utr")} ${e.bonus.utr}`
                                : ""
                            }`
                          : e.bonus.held
                            ? tr("earnings_bonus_held")
                            : tr("earnings_bonus_on_its_way")}
                      </div>
                    </div>
                    <div className={`amt${e.bonus.confirmed ? "" : " pending"}`}>
                      +{e.bonus.amountFormatted}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Colour legend (mock 05 foot) — phrased truthfully: green = landed,
            gold = in review, and ONLY confirmed rows carry a verifiable UTR
            (pending rows don't, so we never imply every row has one). */}
        {entries.length > 0 && (
          <p className="passbook-legend" data-testid="passbook-legend">
            {tr("earnings_legend")}
          </p>
        )}
      </div>
      {hasConfirmed && earnings && (
        <div className="balance-bar">
          <span className="lab">{tr("earnings_available")}</span>
          <span className="amt">
            <span className="seal-mini">
              <SealCheckIcon />
            </span>
            {earnings.totalConfirmedFormatted}
          </span>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------

/**
 * The participant Profile screen (read-only standing record). Fetches
 * /api/profile and renders the privacy-safe fields — college, demographics,
 * admission status, the WhatsApp-alerts opt-in (a status badge, NOT a toggle —
 * build #8 owns consent/withdrawal), trust tier, and member-since. NO raw
 * phone/UPI is ever shown (only hashes exist, A7). Null fields render a neutral
 * "Not set" placeholder. A "Sign out" button at the bottom clears the session.
 *
 * Marigold/payout-green discipline (DESIGN §2/§9): NO payout-green appears here
 * (no confirmed money on this screen); reward marigold is not used either —
 * the profile is a quiet ink-on-surface record.
 */
function ProfileScreen({ tr }: { tr: (k: StringKey) => string }) {
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/profile");
        const data = await res.json();
        if (!alive) return;
        if (data.ok && data.profile) {
          setProfile(data.profile as ProfileData);
          setState("ready");
        } else {
          setState("error");
        }
      } catch {
        if (alive) setState("error");
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  async function onSignOut() {
    setSigningOut(true);
    try {
      await fetch("/api/auth/signout", { method: "POST" });
    } catch {
      /* clear client-side regardless — the redirect re-gates the session */
    }
    window.location.href = "/";
  }

  const langLabel = (lang: string | null): string =>
    lang === "ta"
      ? tr("profile_lang_ta")
      : lang === "en"
        ? tr("profile_lang_en")
        : tr("profile_not_set");

  const trustLabel = (tier: string | null): string => {
    switch (tier) {
      case "new":
        return tr("trust_new");
      case "trusted":
        return tr("trust_trusted");
      case "verified":
        return tr("trust_verified");
      default:
        // Unknown/null → show the raw tier if present, else "Not set".
        return tier ?? tr("profile_not_set");
    }
  };

  const collegeTypeLabel = (type: string | null): string => {
    switch (type) {
      case "engineering":
        return tr("type_engineering");
      case "arts":
        return tr("type_arts");
      case "other":
        return tr("type_other");
      default:
        return type ?? tr("profile_not_set");
    }
  };

  return (
    <>
      <div className="app-pad" style={{ paddingBottom: 6 }}>
        <div className="h-title" style={{ fontSize: 20 }}>
          {tr("profile_title")}
        </div>
      </div>
      <div className="app-pad scroll grow" style={{ paddingTop: 6 }}>
        {state === "loading" ? (
          <div className="empty-card" role="status">
            {tr("profile_loading")}
          </div>
        ) : state === "error" || !profile ? (
          <div className="empty-card" role="alert">
            {tr("profile_error")}
          </div>
        ) : (
          <>
            {/* Admission status — a quiet badge (never payout-green, §9). */}
            <div className="profile-card" data-testid="profile-card">
              <div className="profile-row">
                <span className="k">{tr("profile_admission")}</span>
                <span className="v">
                  <span
                    className={`profile-badge${
                      profile.admissionStatus === "waitlisted"
                        ? " is-waitlisted"
                        : ""
                    }`}
                    data-testid="admission-badge"
                  >
                    {profile.admissionStatus === "waitlisted"
                      ? tr("profile_admission_waitlisted")
                      : tr("profile_admission_admitted")}
                  </span>
                </span>
              </div>
              <ProfileField
                label={tr("profile_college")}
                value={profile.college}
                fallback={tr("profile_not_set")}
              />
              <ProfileField
                label={tr("profile_college_type")}
                value={
                  profile.collegeType
                    ? collegeTypeLabel(profile.collegeType)
                    : null
                }
                fallback={tr("profile_not_set")}
              />
              <ProfileField
                label={tr("profile_year")}
                value={
                  profile.year != null
                    ? tr("profile_year_value").replace(
                        "{n}",
                        String(profile.year),
                      )
                    : null
                }
                fallback={tr("profile_not_set")}
              />
              <ProfileField
                label={tr("profile_city")}
                value={profile.city}
                fallback={tr("profile_not_set")}
              />
              <ProfileField
                label={tr("profile_lang")}
                value={profile.lang ? langLabel(profile.lang) : null}
                fallback={tr("profile_not_set")}
              />
              {/* Trust tier omitted entirely when null (neutral, no clutter). */}
              {profile.trustTier && (
                <ProfileField
                  label={tr("profile_trust")}
                  value={trustLabel(profile.trustTier)}
                  fallback={tr("profile_not_set")}
                />
              )}
            </div>

            {/* Alerts opt-in — READ-ONLY status badge, not a toggle (build #8). */}
            <div className="profile-card" style={{ marginTop: 12 }}>
              <div className="profile-row">
                <span className="k">{tr("profile_alerts")}</span>
                <span className="v">
                  <span
                    className={`profile-badge${
                      profile.alertsOptIn ? " is-on" : ""
                    }`}
                    data-testid="alerts-badge"
                  >
                    {profile.alertsOptIn
                      ? tr("profile_alerts_on")
                      : tr("profile_alerts_off")}
                  </span>
                </span>
              </div>
              <ProfileField
                label={tr("profile_member_since")}
                value={formatSince(profile.createdAt)}
                fallback={tr("profile_not_set")}
              />
            </div>

            {/* Theme — Daylight / Oxblood (Seal foundation, PR1). A quiet
                settings affordance; no payout-green, no rationed marigold (§9). */}
            <ThemeToggle />

            <button
              className="btn btn-ghost"
              style={{ marginTop: 20 }}
              onClick={onSignOut}
              disabled={signingOut}
              data-testid="signout-btn"
            >
              {signingOut ? tr("loading") : tr("profile_signout")}
            </button>
          </>
        )}
      </div>
    </>
  );
}

/** One label/value row; renders a neutral placeholder when the value is null. */
function ProfileField({
  label,
  value,
  fallback,
}: {
  label: string;
  value: string | null;
  fallback: string;
}) {
  return (
    <div className="profile-row">
      <span className="k">{label}</span>
      <span className={`v${value ? "" : " is-empty"}`}>{value ?? fallback}</span>
    </div>
  );
}

/**
 * Initials for the credential seal, derived ONLY from the real `name` (§9: no
 * invented identity). Up to two letters from the first + last word; empty name
 * → empty string (the seal is then omitted, no placeholder shown).
 */
function deriveInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  const first = words[0]![0] ?? "";
  const last = words.length > 1 ? (words[words.length - 1]![0] ?? "") : "";
  return (first + last).toUpperCase();
}

/** Short member-since label for the credential ("Mar 2026"-shaped, but REAL). */
// Senu did not exist before this; anything older (notably the Unix epoch, which
// a synthetic ordering clock can surface) is not a real signup date, so we treat
// it as absent rather than render "Dec 1969".
const MIN_PLAUSIBLE_SINCE_YEAR = 2015;

function isPlausibleSince(d: Date): boolean {
  return !Number.isNaN(d.getTime()) && d.getFullYear() >= MIN_PLAUSIBLE_SINCE_YEAR;
}

function formatSinceShort(iso: string): string {
  const d = new Date(iso);
  if (!isPlausibleSince(d)) return "";
  return d.toLocaleDateString("en-IN", { month: "short", year: "numeric" });
}

/**
 * Render the pride sentence, splitting on the `{amt}` placeholder so the EARNED
 * figure can be emphasised in INK/maroon (`.cred-earned`), NOT payout-green
 * (earned ≠ landed, §9). When the amount isn't loaded yet the placeholder is
 * dropped rather than left as literal "{amt}".
 */
function renderPride(
  template: string,
  amount: string | undefined,
  testid?: string,
) {
  const parts = template.split("{amt}");
  return (
    <>
      {parts[0]}
      {amount !== undefined && (
        <b className="cred-earned" data-testid={testid}>
          {amount}
        </b>
      )}
      {parts[1] ?? ""}
    </>
  );
}

/**
 * Member-since date — calm, locale-aware, day + month + year. Returns null for
 * an absent / implausible date so ProfileField shows its "Not set" fallback
 * (which only triggers on null), never a bogus epoch "31 Dec 1969".
 */
function formatSince(iso: string): string | null {
  const d = new Date(iso);
  if (!isPlausibleSince(d)) return null;
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function BottomNav({
  tr,
  tab,
  onTab,
}: {
  tr: (k: StringKey) => string;
  tab: Tab;
  onTab: (t: Tab) => void;
}) {
  // Mock 02 tab bar: Earn / Passbook / You. Labels read as the mock; the tab
  // CONTRACT (tasks/earnings/profile) is unchanged so all three still switch.
  return (
    <nav className="bottom-nav tabs" aria-label="Primary">
      <button
        className={`tab${tab === "tasks" ? " on active" : ""}`}
        aria-current={tab === "tasks" ? "page" : undefined}
        onClick={() => onTab("tasks")}
      >
        <EarnNavIcon active={tab === "tasks"} />
        {tr("nav_earn")}
      </button>
      <button
        className={`tab${tab === "earnings" ? " on active" : ""}`}
        aria-current={tab === "earnings" ? "page" : undefined}
        onClick={() => onTab("earnings")}
      >
        <PassbookNavIcon />
        {tr("nav_passbook")}
      </button>
      <button
        className={`tab${tab === "profile" ? " on active" : ""}`}
        aria-current={tab === "profile" ? "page" : undefined}
        onClick={() => onTab("profile")}
      >
        <YouNavIcon />
        {tr("nav_you")}
      </button>
    </nav>
  );
}

function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

interface StatusResult {
  completed: boolean;
  confirmed: boolean;
  amountFormatted: string | null;
}

/** Poll /api/tasks/status until a completion resolves (or attempts run out). */
async function pollStatus(token: string): Promise<StatusResult | null> {
  const tries = 8;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(
        `/api/tasks/status?token=${encodeURIComponent(token)}`,
      );
      const data = await res.json();
      if (data.ok && data.completed) {
        return {
          completed: true,
          confirmed: Boolean(data.confirmed),
          amountFormatted: data.amountFormatted ?? null,
        };
      }
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 900));
  }
  return { completed: false, confirmed: false, amountFormatted: null };
}
