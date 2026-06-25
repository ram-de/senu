"use client";
import { useEffect, useRef, useState } from "react";
import type { StringKey } from "../lib/i18n";

/**
 * Task runner — the in-app browser overlay (DESIGN §8.1). The external task
 * (decisionlab.click) runs full-screen INSIDE Senu, wrapped by thin Senu chrome:
 * a header (task name + "A SENU TASK · SECURED" + ✕), a calm count-up timer, and
 * a footer reminder of the reward "₹X when you finish". Kept QUIET during play
 * (§5) — no springs, no marigold sweep mid-task.
 *
 * Launch tier (ARCHITECTURE.md #12): Phase 1 is FIRST-PARTY iframe only — the
 * task loads in a full-screen iframe. Completion is server-verified on return
 * (the S2S HMAC webhook), never page-trusted: closing the overlay or tapping the
 * "finished" CTA only triggers a status poll; the runner can NEVER pay.
 *
 * Finish-CTA gating (#103): the "I've finished" CTA is held DE-EMPHASISED + disabled
 * until the study signals it is genuinely finishable, so a participant can't dead-end
 * by tapping it after only the persona phase. It un-locks on EITHER signal — but the
 * REASON it un-locked is tracked (`readyReason`) and the button is styled by it, so
 * the two un-locks read differently (#103 follow-up):
 *   (a) the task posts `{type:"task_completed"}` (our first-party games do this AFTER
 *       a server-confirmed submit — never before) → reason "completed": the strong
 *       PRIMARY CTA, genuine-completion copy, and (as before) ALSO auto-advances
 *       (calls onFinished as a return signal), OR
 *   (b) a FALLBACK grace timer elapses with NO completion message → reason "fallback":
 *       an ENABLED but SECONDARY button with new-tab-framed copy ("Finished in
 *       another tab?"), for the legit "iframe blocked → finished in a new tab" path
 *       where the parent never hears completion. Without it the button would
 *       soft-lock forever; with the secondary styling it never masquerades as a
 *       confident "you're done" CTA mid-task.
 * Precedence: "completed" outranks "fallback" — a `task_completed` arriving AFTER the
 * timer UPGRADES fallback → completed (promote to primary), and once "completed" the
 * reason never downgrades; the fallback timer must never overwrite it.
 * This is affordance only: in EVERY state the CTA still merely POLLS (onFinished) —
 * the server remains the sole payout authority (§8.1). A faked `task_completed` from a
 * hostile iframe only un-greys a button whose poll then finds no completion.
 */

/** Fallback un-lock when the host never posts `task_completed` and no effort floor
 *  is known — a sensible minimum a participant couldn't realistically beat anyway.
 *  Kept short so a fast, legitimately-quick task never feels stuck. */
const DEFAULT_READY_FALLBACK_MS = 20_000;

export function TaskRunner({
  tr,
  title,
  reward,
  variablePayout,
  rewardMaxFormatted,
  launchUrl,
  readyAfterMs,
  onClose,
  onFinished,
  onDevComplete,
}: {
  tr: (k: StringKey) => string;
  title: string;
  reward: string;
  /**
   * #129 — variable-payout (Beat the Clock) study: the realized ₹ varies with play,
   * so the wrapper must NOT show a single flat number. When true, the header chip's
   * `reward` is the GUARANTEED FLOOR (still locked until finish) and the footer line
   * communicates the upside ("guaranteed — earn up to ₹60 by playing well"). The
   * in-game runtime (#113) already shows the honest running ₹ inside the iframe; the
   * wrapper frames floor + cap so neither surface implies a ₹ the server won't pay.
   * Absent/false ⇒ a flat study, rendered byte-identical to before.
   */
  variablePayout?: boolean | undefined;
  /** Formatted hard cap for a variable-payout study (the "up to ₹Y"). */
  rewardMaxFormatted?: string | undefined;
  launchUrl: string;
  /** The task's minimum-duration / effort floor in ms — the participant legitimately
   *  can't finish before it, so it is the natural fallback un-lock for the finish CTA
   *  when the host never posts `task_completed`. Falls back to a constant when absent
   *  or non-positive (so the button can never soft-lock). */
  readyAfterMs?: number;
  onClose: () => void;
  onFinished: () => void;
  /** DEV-ONLY: stand in for the task-host completion webhook (no-DB local path).
   *  Rendered only in non-production builds (see footer). */
  onDevComplete?: () => void;
}) {
  const [elapsed, setElapsed] = useState(0);
  const startRef = useRef(Date.now());
  // The finish CTA is gated until the study signals it is finishable (#103), and we
  // track WHY it un-locked so the button can be styled by reason (#103 follow-up):
  //   null        → no signal yet: disabled + de-emphasised (locked look).
  //   "fallback"  → grace timer elapsed, NO completion message: enabled but SECONDARY,
  //                 new-tab-framed copy.
  //   "completed" → got `task_completed`: the strong PRIMARY CTA (also auto-advances).
  // "completed" outranks "fallback" and never downgrades (see setters below).
  const [readyReason, setReadyReason] = useState<null | "completed" | "fallback">(null);
  const ready = readyReason !== null;

  // #129 — only treat this as a variable-payout study when we actually have a cap
  // to show; otherwise fall back to the flat copy (defensive, keeps flat studies
  // byte-identical even if `variablePayout` were ever set without a cap).
  const isRange = Boolean(variablePayout && rewardMaxFormatted);
  // The footer reminder line: flat = "₹X when you finish"; range = the floor is
  // guaranteed and grows toward the cap by playing well (no flat misleading number).
  const rangeReminder = isRange
    ? tr("runner_reward_range_reminder").replace(
        "{max}",
        rewardMaxFormatted as string,
      )
    : null;

  // Calm count-up timer (instant tick, no spring — §5 frequency-gated).
  useEffect(() => {
    const id = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startRef.current) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, []);

  // A first-party task can postMessage `task_completed` back; honor it as a
  // RETURN signal only (it still triggers a server poll, never a payout, §8.1).
  // It ALSO un-locks the finish CTA (#103) — but the poll is the real gate, so a
  // forged message just un-greys a button whose poll then resolves nothing.
  useEffect(() => {
    function onMessage(e: MessageEvent) {
      const d = e.data as { type?: string } | undefined;
      if (d?.type === "task_completed") {
        // Genuine completion → reason "completed" (PRIMARY). This is the only path
        // that auto-advances (return signal). Setting it after a prior "fallback"
        // UPGRADES the button to primary.
        setReadyReason("completed");
        onFinished();
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onFinished]);

  // FALLBACK un-lock (#103): an unknown host may never post `task_completed`, so
  // tie the CTA's un-lock to the task's effort floor (you can't finish before it)
  // — or a sensible constant when none is known. This guarantees the button never
  // soft-locks. It only enables the CTA; it never auto-finishes (no premature poll).
  useEffect(() => {
    const delay =
      readyAfterMs && readyAfterMs > 0 ? readyAfterMs : DEFAULT_READY_FALLBACK_MS;
    const id = setTimeout(
      // Only flip to "fallback" if no completion message has already arrived —
      // "completed" outranks "fallback" and must never be overwritten by the timer.
      () => setReadyReason((prev) => (prev === "completed" ? prev : "fallback")),
      delay,
    );
    return () => clearTimeout(id);
  }, [readyAfterMs]);

  return (
    <main className="screen runner" data-screen="runner" role="dialog" aria-label={title}>
      {/* Senu overlay header (§8.1) */}
      <div className="runner-head">
        <span className="runner-dot" aria-hidden>
          <span />
        </span>
        <div className="runner-id">
          <div className="t">{title}</div>
          <div className="sub">{tr("runner_secured")}</div>
        </div>
        {/* Locked reward pill (mock 03 "🔒 ₹40"): a trust cue, but the money is
            PENDING — rendered ink/maroon with a lock glyph, NEVER payout-green
            (§9: no money has landed mid-task; the lock reinforces "not yet yours"). */}
        <span
          className="runner-reward-locked tnum"
          // a11y: the visible child is the bare amount; the aria-label REPLACES
          // it, so it must carry the amount too — else SR users hear "locked
          // until you finish" without the ₹ figure (codex P2).
          aria-label={`${reward} — ${
            isRange ? tr("runner_reward_locked_range") : tr("runner_reward_locked")
          }`}
          data-testid="runner-reward-locked"
          data-variable-payout={isRange ? "true" : undefined}
        >
          <span className="lock" aria-hidden>
            🔒
          </span>
          <span className="amt">{reward}</span>
        </span>
        <span className="runner-timer tnum" aria-label="elapsed">
          {formatClock(elapsed)}
        </span>
        <button className="runner-close" onClick={onClose} aria-label={tr("runner_close")}>
          ✕
        </button>
      </div>

      {/* External task viewport — first-party iframe (§8.1 / #12) */}
      <iframe
        className="runner-frame"
        src={launchUrl}
        title={title}
        // Sandboxed: the task runs but cannot navigate Senu or pop dialogs.
        sandbox="allow-scripts allow-forms allow-same-origin"
        data-testid="runner-frame"
      />

      {/* Senu footer — calm reward reminder + a return CTA (no payout here) */}
      <div className="runner-foot">
        {/* §8.1 honesty note (mock 03 .review): completion-quality, payout only
            AFTER acceptance, no right answer. The runner itself never pays. */}
        <p className="runner-quality-note" data-testid="runner-quality-note">
          {tr("runner_quality_note")}
        </p>
        {/* #129 — FLAT study: "₹X when you finish" (unchanged). VARIABLE-PAYOUT
            (Beat the Clock): the chip stays the guaranteed floor, and this line
            frames the upside ("₹20 guaranteed — earn up to ₹60 by playing well")
            rather than a single flat number. The honest running ₹ toward the cap
            is shown by the in-game runtime (#113) inside the iframe. */}
        <div
          className="runner-reminder"
          // Test hook ONLY on the variable-payout path — a flat study's reminder DOM
          // stays byte-identical to before (#129 guardrail).
          data-testid={isRange ? "runner-reminder" : undefined}
        >
          <span className="amt">{reward}</span>{" "}
          <span className="lab">
            {rangeReminder ?? tr("runner_reward_reminder")}
          </span>
        </div>
        {/* Finish CTA — gated until the study signals completion (#103), styled by
            WHY it un-locked (#103 follow-up):
              • null      → disabled + de-emphasised (ghost) + helper hint, so a
                            participant can't dead-end by tapping it mid-task.
              • "completed" → strong PRIMARY CTA (genuine-completion copy).
              • "fallback"  → ENABLED but SECONDARY (subordinate, visually distinct
                            from the disabled-locked state) + new-tab-framed copy.
            Either way it only POLLS (§8.1) — never a payout shortcut. */}
        <button
          className={`btn ${
            readyReason === "completed"
              ? "btn-primary"
              : readyReason === "fallback"
                ? "btn-secondary"
                : "btn-ghost"
          }`}
          onClick={onFinished}
          disabled={!ready}
          aria-disabled={!ready}
          data-testid="runner-done-cta"
          data-ready={ready ? "true" : "false"}
          data-ready-reason={readyReason ?? "locked"}
        >
          {readyReason === "fallback"
            ? tr("runner_done_cta_fallback")
            : tr("runner_done_cta")}
        </button>
        {!ready && (
          <p className="runner-finish-hint" data-testid="runner-finish-hint">
            {tr("runner_finish_locked_hint")}
          </p>
        )}
        {/* Escape hatch: a task host can block iframe embedding (X-Frame-Options /
            frame-ancestors), which JS can't reliably detect, leaving a blank
            viewport. An always-present "open in a new tab" link is the robust
            fallback — the task runs in its own tab and still reports completion
            server-side (the launch URL carries the S2S redirect). */}
        <a
          className="runner-trouble"
          href={launchUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="runner-open-newtab"
        >
          {tr("runner_trouble_loading")}
        </a>
        {/* DEV-ONLY: the external task host blocks framing / has no local backend,
            so this simulates the signed completion to close the loop on localhost.
            `process.env.NODE_ENV` is inlined at build → absent from the prod bundle. */}
        {process.env.NODE_ENV !== "production" && onDevComplete && (
          <button
            type="button"
            className="runner-dev-complete"
            onClick={onDevComplete}
            data-testid="dev-complete"
          >
            ▸ Simulate task completion (dev)
          </button>
        )}
        <div className="runner-secured-foot">{tr("runner_progress_saved")}</div>
      </div>
    </main>
  );
}

function formatClock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}
