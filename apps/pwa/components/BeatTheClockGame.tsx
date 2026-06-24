"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BeatTheClockSessionView,
  BtcComprehensionItem,
  BtcDealView,
  BtcPersonaItem,
} from "@senu/core";

/**
 * Beat the Clock native runtime (epic #112) — the participant-facing, spec-driven
 * timed-deal phone game. Mobile-first, instantly legible.
 *
 * FLOW (the order is the contamination firewall — persona BEFORE the manipulation):
 *   intro → PERSONA (covariates, pre-session) → COMPREHENSION check → SESSION (a
 *   5-minute timed dash over a feed of cash "deals", each costing in-session TIME to
 *   claim; the claim runs a per-deal countdown that draws down a SINGLE shared
 *   session clock; a sticky header shows the session timer + running ₹ earned) →
 *   DONE.
 *
 * The ARM is assigned SERVER-SIDE: this component receives only the arm's
 * PRESENTATION (the resolved deal feed — already sorted + decorated — and the timer
 * style), NEVER the arm name. The arm changes presentation ONLY; the deal SET and
 * every deal's value/time are arm-invariant (the firewall) — the server resolved
 * the feed, so the client cannot alter which deals exist or what they're worth. The
 * completion is SIGNED SERVER-SIDE at the submit route; the conversion outcome never
 * changes the participant's payout (flat this ticket; choice-linked is #113).
 *
 * BEHAVIOR CAPTURE (#112): which deals were claimed, the claim order, per-claim
 * timing, time used, ₹ earned, and abandons are recorded in `behaviorRef` for the
 * later choice-linked payout (#113) + export envelope (#114). They are NOT added to
 * the signed completion payload this ticket — only the binary `converted` outcome +
 * persona + (server-graded) comprehension ride the EXISTING flat completion path.
 *
 * NO MONETARY UX (#112): because the payout is FLAT this ticket (the choice-linked
 * payout is #113), the participant UI shows NO running ₹ wallet, NO guaranteed
 * floor / cap, and NO "you earned ₹X" — surfacing a variable reward the flat path
 * does not deliver would mislead the participant. The progress signal is the
 * non-monetary count of deals claimed; the result screen is the same generic
 * "reward is on its way" the GTP / battery runners show. The ₹ values per deal are
 * still shown (they are the in-game opportunity-cost signal — what each claim is
 * "worth in time"), but they are never summed into a displayed payout.
 */

type Phase = "intro" | "persona" | "comprehension" | "session" | "done";

/** The session-clock tick interval (ms). Drives both the shared clock and the
 * active claim's countdown — one timer, one source of truth (no clock drift). */
const TICK_MS = 100;
/** Header timer "warning" / "critical" thresholds (seconds remaining). */
const WARN_AT_S = 30;
const CRIT_AT_S = 10;

/** One recorded claim, for the later payout/export tickets (#113/#114). */
interface ClaimRecord {
  /** The deal id claimed (a real pool id, or `decoy:<targetId>` for the decoy). */
  dealId: string;
  valuePaise: number;
  timeCostS: number;
  /** Was this an injected decoy? (presentation-only sibling). */
  isDecoy: boolean;
  /** Session seconds elapsed when the claim STARTED. */
  startedAtElapsedS: number;
  /** Session seconds elapsed when the claim COMPLETED (countdown finished). */
  completedAtElapsedS: number;
}

/** The full behavior trace captured during a session — the raw material the
 * choice-linked payout (#113) + export envelope (#114) will consume. Held in a ref
 * (never posted to the server this ticket — the completion payload is unchanged). */
interface BehaviorTrace {
  claims: ClaimRecord[];
  /** A claim the participant START-ed but the clock ran out before it finished. */
  abandonedDealId: string | null;
  /** Total session seconds used (= sessionDurationS when the clock fully ran). */
  timeUsedS: number;
  /** Sum of claimed deal values, in paise (the ₹ earned beyond the floor). */
  earnedPaise: number;
}

export function BeatTheClockGame({
  studyId,
  token,
  view,
  personaItems,
  comprehension,
}: {
  studyId: string;
  token: string;
  /** The SERVER-resolved session view: the arm's presentation feed + timer style +
   * the session clock + display-only payout bounds. NEVER the arm name. */
  view: BeatTheClockSessionView;
  personaItems: BtcPersonaItem[];
  comprehension: BtcComprehensionItem;
}) {
  const [phase, setPhase] = useState<Phase>("intro");
  const [persona, setPersona] = useState<Record<string, string>>({});
  const [comprehensionChoice, setComprehensionChoice] = useState<string | null>(
    null,
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const personaComplete = personaItems.every((it) => persona[it.id]);

  // The behavior trace — captured during the session, consumed by #113/#114 later.
  // A ref so updates during the rapid clock loop never thrash React renders.
  const behaviorRef = useRef<BehaviorTrace>({
    claims: [],
    abandonedDealId: null,
    timeUsedS: 0,
    earnedPaise: 0,
  });

  const submit = useCallback(
    async (trace: BehaviorTrace) => {
      setSubmitting(true);
      setError(null);
      // CONVERTED = the participant cleared the floor by genuinely engaging (claimed
      // at least one deal). This is the binary primary outcome the EXISTING flat
      // completion path carries — the rich trace stays client-side for #113/#114.
      const converted = trace.claims.length > 0;
      try {
        const res = await fetch(`/game/${studyId}/submit`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // The server is the authority for the arm (assigned from the token), the
          // attention grade (it grades the RAW comprehension choice), and the
          // duration (server-measured from play-start). The browser holds no arm, no
          // secret, no signature. The payout is FLAT (the conversion outcome never
          // changes it); the choice-linked payout is #113.
          body: JSON.stringify({
            token,
            persona,
            converted,
            comprehensionChoice,
          }),
        });
        const data = (await res.json()) as { ok?: boolean; reason?: string };
        if (!res.ok || !data.ok) {
          setError(data.reason ?? "submit_failed");
          setSubmitting(false);
          return;
        }
        setPhase("done");
        notifyParentCompleted();
      } catch {
        setError("network_error");
      } finally {
        setSubmitting(false);
      }
    },
    [studyId, token, persona, comprehensionChoice],
  );

  return (
    <main className="screen game" data-screen="game" data-testid="btc-game">
      {phase === "intro" && (
        <Intro
          durationS={view.sessionDurationS}
          onStart={() => setPhase("persona")}
        />
      )}

      {phase === "persona" && (
        <PersonaPhase
          items={personaItems}
          values={persona}
          onChange={(id, v) => setPersona((p) => ({ ...p, [id]: v }))}
          complete={personaComplete}
          onNext={() => setPhase("comprehension")}
        />
      )}

      {phase === "comprehension" && (
        <ComprehensionPhase
          item={comprehension}
          choice={comprehensionChoice}
          onChoose={setComprehensionChoice}
          onNext={() => setPhase("session")}
        />
      )}

      {phase === "session" && (
        <SessionPhase
          view={view}
          submitting={submitting}
          error={error}
          onFinish={(trace) => {
            behaviorRef.current = trace;
            void submit(trace);
          }}
        />
      )}

      {phase === "done" && <Done />}
    </main>
  );
}

/** Notify the embedding Senu runner that the task is COMPLETE (#103). Called ONLY
 * after a server-confirmed submit. A no-op when the game isn't framed. (Identical
 * to the GTP / battery runners.) */
function notifyParentCompleted(): void {
  if (typeof window === "undefined" || window.parent === window) return;
  try {
    window.parent.postMessage({ type: "task_completed" }, "*");
  } catch {
    /* cross-origin / blocked — the runner's fallback timer still un-locks it */
  }
}

// --- formatting helpers -----------------------------------------------------

/** Format paise as a whole-rupee label (the deals are whole-rupee values). */
function rupees(paise: number): string {
  return `₹${Math.round(paise / 100)}`;
}

/** Format seconds as m:ss for the session clock. */
function clock(totalS: number): string {
  const s = Math.max(0, Math.ceil(totalS));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, "0")}`;
}

// --- phases -----------------------------------------------------------------

function Intro({
  durationS,
  onStart,
}: {
  durationS: number;
  onStart: () => void;
}) {
  const minutes = Math.round(durationS / 60);
  return (
    <div className="game-card" data-testid="btc-intro">
      <h1 className="game-title">Beat the Clock</h1>
      <p className="game-lede">
        A {minutes}-minute dash. Grab the deals worth your time — but every deal
        costs seconds, and there are more than you can grab. Choose wisely.
      </p>
      <button className="btn btn-primary" onClick={onStart} data-testid="btc-start">
        Start
      </button>
    </div>
  );
}

function PersonaPhase({
  items,
  values,
  onChange,
  complete,
  onNext,
}: {
  items: BtcPersonaItem[];
  values: Record<string, string>;
  onChange: (id: string, value: string) => void;
  complete: boolean;
  onNext: () => void;
}) {
  return (
    <div className="game-card" data-testid="btc-persona">
      <p className="game-step">A little about you</p>
      {items.map((item) => (
        <fieldset className="game-fieldset" key={item.id}>
          <legend className="game-prompt">{item.prompt}</legend>
          <div className="game-options">
            {item.options.map((opt) => (
              <button
                type="button"
                key={opt.value}
                className={
                  "game-option" +
                  (values[item.id] === opt.value ? " is-selected" : "")
                }
                aria-pressed={values[item.id] === opt.value}
                onClick={() => onChange(item.id, opt.value)}
                data-testid={`persona-${item.id}-${opt.value}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </fieldset>
      ))}
      <button
        className="btn btn-primary"
        disabled={!complete}
        onClick={onNext}
        data-testid="btc-persona-next"
      >
        Continue
      </button>
    </div>
  );
}

function ComprehensionPhase({
  item,
  choice,
  onChoose,
  onNext,
}: {
  item: BtcComprehensionItem;
  choice: string | null;
  onChoose: (value: string) => void;
  onNext: () => void;
}) {
  return (
    <div className="game-card" data-testid="btc-comprehension">
      <p className="game-step">Quick check</p>
      <fieldset className="game-fieldset">
        <legend className="game-prompt">{item.prompt}</legend>
        <div className="game-options">
          {item.options.map((opt) => (
            <button
              type="button"
              key={opt.value}
              className={
                "game-option" + (choice === opt.value ? " is-selected" : "")
              }
              aria-pressed={choice === opt.value}
              onClick={() => onChoose(opt.value)}
              data-testid={`comprehension-${opt.value}`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </fieldset>
      <button
        className="btn btn-primary"
        disabled={choice === null}
        onClick={onNext}
        data-testid="btc-comprehension-next"
      >
        Continue
      </button>
    </div>
  );
}

/**
 * The timed session: a single shared clock counts down `sessionDurationS`; claiming
 * a deal starts a per-deal countdown of `timeCostS` that draws from the SAME clock
 * (one deal claims at a time). When a claim's countdown finishes, the deal's value
 * is added to ₹ earned. When the session clock hits 0, the session ends → the
 * behavior trace is handed up to submit. The arm's PRESENTATION (feed order, badge,
 * savings pill, decoy, timer style) is whatever the SERVER resolved into `view`.
 */
function SessionPhase({
  view,
  submitting,
  error,
  onFinish,
}: {
  view: BeatTheClockSessionView;
  submitting: boolean;
  error: string | null;
  onFinish: (trace: BehaviorTrace) => void;
}) {
  const { deals, timerStyle, sessionDurationS } = view;

  const [timeLeftS, setTimeLeftS] = useState(sessionDurationS);
  const [claimedIds, setClaimedIds] = useState<Set<string>>(() => new Set());
  /** The currently-claiming deal + its countdown remaining (seconds), or null. */
  const [active, setActive] = useState<{ dealId: string; remainingS: number } | null>(
    null,
  );

  // Mutable mirrors so the single interval can read/write without stale closures.
  const timeLeftRef = useRef(sessionDurationS);
  const activeRef = useRef<{ deal: BtcDealView; remainingS: number } | null>(null);
  // ₹ earned is tracked internally (in the trace, for #113/#114) but NEVER shown as
  // a running wallet — the payout is flat this ticket, so a ₹ tally would mislead.
  const earnedRef = useRef(0);
  const claimedRef = useRef<Set<string>>(new Set());
  const traceRef = useRef<BehaviorTrace>({
    claims: [],
    abandonedDealId: null,
    timeUsedS: 0,
    earnedPaise: 0,
  });
  // `endedRef` stops the clock the moment the session is over (clock-out OR finish);
  // `submittedRef` guards the one-shot trace hand-off but is RESET on a failed
  // submit so the participant can retry Finish. Two flags so a failed retry never
  // re-enters the clock.
  const endedRef = useRef(false);
  const submittedRef = useRef(false);
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  const elapsedS = useCallback(
    () => sessionDurationS - timeLeftRef.current,
    [sessionDurationS],
  );

  const finish = useCallback(() => {
    // Stop the clock + any in-flight claim immediately on the first finish.
    if (!endedRef.current) {
      endedRef.current = true;
      // An in-flight claim when the session ends is an ABANDON (started, never
      // completed) — record it, but it earns nothing (only COMPLETED claims bank).
      if (activeRef.current) {
        traceRef.current.abandonedDealId = activeRef.current.deal.id;
      }
      traceRef.current.timeUsedS = Math.min(
        sessionDurationS,
        Math.round(elapsedS()),
      );
      traceRef.current.earnedPaise = earnedRef.current;
    }
    // Hand the trace up at most once per successful submit. On a failed submit the
    // parent re-enables Finish; allow re-submitting the same (frozen) trace.
    if (submittedRef.current) return;
    submittedRef.current = true;
    onFinishRef.current(traceRef.current);
  }, [sessionDurationS, elapsedS]);

  // Allow a retry after a failed submit: when the parent clears `submitting` while
  // still on the session phase and an error is showing, re-arm the one-shot guard.
  useEffect(() => {
    if (error && !submitting) submittedRef.current = false;
  }, [error, submitting]);

  // The ONE session timer: ticks the shared clock and (if a claim is active) its
  // countdown. A single interval = a single source of truth, no clock drift. It
  // stops the moment the session has ended (clock-out or finish), so it can never
  // mutate claim state while a submit is in flight.
  useEffect(() => {
    const id = setInterval(() => {
      if (endedRef.current) {
        clearInterval(id);
        return;
      }
      const dt = TICK_MS / 1000;
      // Shared clock.
      timeLeftRef.current = Math.max(0, timeLeftRef.current - dt);
      setTimeLeftS(timeLeftRef.current);

      // Active claim's countdown (drawn from the same elapsed time).
      const a = activeRef.current;
      if (a) {
        a.remainingS = Math.max(0, a.remainingS - dt);
        if (a.remainingS <= 0) {
          // Claim COMPLETED: bank the value (arm-invariant — verbatim from the view).
          earnedRef.current += a.deal.valuePaise;
          claimedRef.current.add(a.deal.id);
          traceRef.current.claims.push({
            dealId: a.deal.id,
            valuePaise: a.deal.valuePaise,
            timeCostS: a.deal.timeCostS,
            isDecoy: a.deal.isDecoy,
            startedAtElapsedS: Math.round(
              elapsedS() - a.deal.timeCostS + a.remainingS,
            ),
            completedAtElapsedS: Math.round(elapsedS()),
          });
          activeRef.current = null;
          setClaimedIds(new Set(claimedRef.current));
          setActive(null);
        } else {
          setActive({ dealId: a.deal.id, remainingS: a.remainingS });
        }
      }

      if (timeLeftRef.current <= 0) {
        clearInterval(id);
        finish();
      }
    }, TICK_MS);
    return () => clearInterval(id);
  }, [elapsedS, finish]);

  const claim = useCallback(
    (deal: BtcDealView) => {
      // A decoy is presentation-only — never claimable (the firewall: the ACTIONABLE
      // deal set stays arm-invariant). One claim at a time; never re-claim a banked
      // deal; never claim past the end or more time than the clock has left.
      if (
        !deal.claimable ||
        endedRef.current ||
        activeRef.current ||
        claimedRef.current.has(deal.id) ||
        timeLeftRef.current <= 0
      ) {
        return;
      }
      activeRef.current = { deal, remainingS: deal.timeCostS };
      setActive({ dealId: deal.id, remainingS: deal.timeCostS });
    },
    [],
  );

  const loud = timerStyle === "loud";
  const warn = timeLeftS <= WARN_AT_S && timeLeftS > CRIT_AT_S;
  const crit = timeLeftS <= CRIT_AT_S;
  const timerClass =
    "btc-timer" +
    (loud ? " is-loud" : "") +
    (warn ? " is-warn" : "") +
    (crit ? " is-crit" : "");

  return (
    <div className="game-card btc-session" data-testid="btc-session">
      <header className="btc-statbar" data-testid="btc-statbar">
        <div
          className={timerClass}
          data-testid="btc-clock"
          data-loud={loud ? "true" : "false"}
          aria-live="off"
        >
          <span className="btc-stat-label">
            {loud ? "⏰ Hurry — time left" : "Time left"}
          </span>
          <span className="btc-stat-value tnum">{clock(timeLeftS)}</span>
        </div>
        {/* Non-monetary progress (the payout is flat this ticket — #113): the count
            of deals grabbed, NOT a running ₹ wallet that would imply a variable
            reward the flat completion path does not pay. */}
        <div className="btc-wallet" data-testid="btc-grabbed">
          <span className="btc-stat-label">Deals grabbed</span>
          <span className="btc-stat-value tnum">{claimedIds.size}</span>
        </div>
      </header>

      <p className="game-step">
        {loud ? "Grab them before the clock runs out!" : "Tap Claim — but mind the clock"}
      </p>

      {error && (
        <p className="field-error" data-testid="btc-error" role="alert">
          Something went wrong. Please try again.
        </p>
      )}

      <ul className="btc-feed" data-testid="btc-feed">
        {deals.map((deal) => {
          const claimed = claimedIds.has(deal.id);
          const isActive = active?.dealId === deal.id;
          const progress = isActive
            ? Math.min(
                100,
                Math.max(
                  0,
                  (100 * (deal.timeCostS - (active?.remainingS ?? deal.timeCostS))) /
                    deal.timeCostS,
                ),
              )
            : 0;
          // Don't offer a claim that physically cannot finish in the time left
          // (so a participant never starts an un-completable claim). A decoy is
          // presentation-only and is NEVER claimable (the actionable set stays
          // arm-invariant — the firewall).
          const tooLong = deal.timeCostS > timeLeftS;
          const disabled =
            !deal.claimable ||
            claimed ||
            submitting ||
            (active !== null && !isActive) ||
            tooLong;
          return (
            <li
              key={deal.id}
              className={
                "btc-deal" +
                (claimed ? " is-claimed" : "") +
                (deal.isDecoyTarget ? " is-target" : "") +
                (deal.isDecoy ? " is-decoy" : "")
              }
              data-testid={`btc-deal-${deal.id}`}
            >
              <span className="btc-deal-emoji" aria-hidden="true">
                {deal.emoji}
              </span>
              <span className="btc-deal-body">
                <span className="btc-deal-name">
                  {deal.name}
                  {deal.badge && (
                    <span className="btc-badge" data-testid={`btc-badge-${deal.id}`}>
                      {deal.badge}
                    </span>
                  )}
                </span>
                <span className="btc-deal-meta">
                  <span className="btc-deal-value tnum">{rupees(deal.valuePaise)}</span>
                  {deal.savingsLabel && (
                    <span
                      className="btc-save"
                      data-testid={`btc-save-${deal.id}`}
                    >
                      {deal.savingsLabel}
                    </span>
                  )}
                  <span className="btc-deal-time tnum">⏱ {deal.timeCostS}s</span>
                </span>
              </span>
              <button
                type="button"
                className={"btn btn-primary btc-claim" + (claimed ? " is-done" : "")}
                disabled={disabled}
                onClick={() => claim(deal)}
                data-testid={`btc-claim-${deal.id}`}
              >
                {!deal.claimable ? "—" : claimed ? "✓" : isActive ? "…" : "Claim"}
              </button>
              {isActive && (
                <span
                  className="btc-progress"
                  data-testid={`btc-progress-${deal.id}`}
                  style={{ width: `${progress}%` }}
                />
              )}
            </li>
          );
        })}
      </ul>

      <button
        className="btn btn-ghost btc-finish"
        disabled={submitting}
        onClick={finish}
        data-testid="btc-finish"
      >
        {submitting ? "Finishing…" : "I'm done — finish early"}
      </button>
    </div>
  );
}

function Done() {
  // Generic, NON-monetary result (mirrors the GTP / battery runners): the payout is
  // flat this ticket (#113), so the done screen never claims a variable "you earned
  // ₹X" the completion path doesn't pay.
  const label = useMemo(() => "Thanks — your reward is on its way.", []);
  return (
    <div className="game-card" data-testid="btc-done">
      <h2 className="game-title">All done</h2>
      <p className="game-lede">{label}</p>
    </div>
  );
}
