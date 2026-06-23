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
 */
export function TaskRunner({
  tr,
  title,
  reward,
  launchUrl,
  onClose,
  onFinished,
  onDevComplete,
}: {
  tr: (k: StringKey) => string;
  title: string;
  reward: string;
  launchUrl: string;
  onClose: () => void;
  onFinished: () => void;
  /** DEV-ONLY: stand in for the task-host completion webhook (no-DB local path).
   *  Rendered only in non-production builds (see footer). */
  onDevComplete?: () => void;
}) {
  const [elapsed, setElapsed] = useState(0);
  const startRef = useRef(Date.now());

  // Calm count-up timer (instant tick, no spring — §5 frequency-gated).
  useEffect(() => {
    const id = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startRef.current) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, []);

  // A first-party task can postMessage `task_completed` back; honor it as a
  // RETURN signal only (it still triggers a server poll, never a payout, §8.1).
  useEffect(() => {
    function onMessage(e: MessageEvent) {
      const d = e.data as { type?: string } | undefined;
      if (d?.type === "task_completed") onFinished();
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onFinished]);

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
          aria-label={`${reward} — ${tr("runner_reward_locked")}`}
          data-testid="runner-reward-locked"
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
        <div className="runner-reminder">
          <span className="amt">{reward}</span>{" "}
          <span className="lab">{tr("runner_reward_reminder")}</span>
        </div>
        <button className="btn btn-primary" onClick={onFinished}>
          {tr("runner_done_cta")}
        </button>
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
