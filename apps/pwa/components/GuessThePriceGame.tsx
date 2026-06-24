"use client";
import { useMemo, useState } from "react";
import type {
  ComprehensionItem,
  GuessThePriceProduct,
  PersonaItem,
} from "@senu/core";

/**
 * Guess-the-Price native runtime (epic #87, build 3/5) — the participant-facing,
 * spec-driven phone game. Mobile-first, instantly legible (famous-format).
 *
 * FLOW (the order is the contamination firewall — persona BEFORE the manipulation):
 *   intro → PERSONA (covariates, pre-trial) → COMPREHENSION check → TRIAL (the
 *   product, with or without the server-assigned price anchor) → BUY decision
 *   (`bought` = primary outcome / conversion) → DONE.
 *
 * The ARM is assigned SERVER-SIDE (this component only receives whether to show
 * the anchor — never the arm name) and the completion is SIGNED SERVER-SIDE at
 * the submit route. The buy/keep choice never changes the participant's payout.
 */

type Phase =
  | "intro"
  | "persona"
  | "comprehension"
  | "trial"
  | "result"
  | "done";

export function GuessThePriceGame({
  studyId,
  token,
  anchorShown,
  anchorLabel,
  product,
  personaItems,
  comprehension,
}: {
  studyId: string;
  token: string;
  /** Server-assigned: show the price anchor before the buy decision? (manipulation). */
  anchorShown: boolean;
  anchorLabel: string | null;
  product: GuessThePriceProduct;
  personaItems: PersonaItem[];
  comprehension: ComprehensionItem;
}) {
  const [phase, setPhase] = useState<Phase>("intro");
  const [persona, setPersona] = useState<Record<string, string>>({});
  const [comprehensionChoice, setComprehensionChoice] = useState<string | null>(
    null,
  );
  const [bought, setBought] = useState<boolean | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const personaComplete = personaItems.every((it) => persona[it.id]);

  async function submit(boughtChoice: boolean) {
    setBought(boughtChoice);
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/game/${studyId}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The server is the authority for the arm (assigned from the token), the
        // attention grade (it grades the RAW comprehension choice), and the
        // duration (server-measured from play-start). The browser holds no arm, no
        // secret, no signature — and asserts neither pass/fail nor timing.
        body: JSON.stringify({
          token,
          persona,
          bought: boughtChoice,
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
      // The server CONFIRMED the completion (signed at the submit route). Tell the
      // Senu runner (our parent frame) so it can un-lock the finish CTA (#103). We
      // post ONLY now — never before the server confirms — so the button un-greys
      // exactly on a real completion. The runner still polls (§8.1); this is just
      // the return signal. No-op when not framed (window === window.parent).
      notifyParentCompleted();
    } catch {
      setError("network_error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="screen game" data-screen="game" data-testid="gtp-game">
      {phase === "intro" && (
        <Intro onStart={() => setPhase("persona")} />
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
          onNext={() => setPhase("trial")}
        />
      )}

      {phase === "trial" && (
        <TrialPhase
          product={product}
          anchorShown={anchorShown}
          anchorLabel={anchorLabel}
          submitting={submitting}
          error={error}
          onDecide={submit}
        />
      )}

      {phase === "done" && <Done bought={bought} />}
    </main>
  );
}

/**
 * Notify the embedding Senu runner that the task is COMPLETE (#103). Called ONLY
 * after a server-confirmed submit, so the runner un-locks its finish CTA exactly
 * on a real completion (never prematurely). The runner treats this purely as a
 * return signal — it still polls the server, which stays the sole payout authority
 * (§8.1). A no-op when the game isn't framed (window.parent === window).
 */
function notifyParentCompleted(): void {
  if (typeof window === "undefined" || window.parent === window) return;
  try {
    window.parent.postMessage({ type: "task_completed" }, "*");
  } catch {
    /* cross-origin / blocked — the runner's fallback timer still un-locks it */
  }
}

// --- phases -----------------------------------------------------------------

function Intro({ onStart }: { onStart: () => void }) {
  return (
    <div className="game-card" data-testid="gtp-intro">
      <h1 className="game-title">Guess the Price</h1>
      <p className="game-lede">
        A few quick questions about you, then one product to decide on. About a
        minute.
      </p>
      <button
        className="btn btn-primary"
        onClick={onStart}
        data-testid="gtp-start"
      >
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
  items: PersonaItem[];
  values: Record<string, string>;
  onChange: (id: string, value: string) => void;
  complete: boolean;
  onNext: () => void;
}) {
  return (
    <div className="game-card" data-testid="gtp-persona">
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
        data-testid="gtp-persona-next"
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
  item: ComprehensionItem;
  choice: string | null;
  onChoose: (value: string) => void;
  onNext: () => void;
}) {
  return (
    <div className="game-card" data-testid="gtp-comprehension">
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
        data-testid="gtp-comprehension-next"
      >
        Continue
      </button>
    </div>
  );
}

function TrialPhase({
  product,
  anchorShown,
  anchorLabel,
  submitting,
  error,
  onDecide,
}: {
  product: GuessThePriceProduct;
  anchorShown: boolean;
  anchorLabel: string | null;
  submitting: boolean;
  error: string | null;
  onDecide: (bought: boolean) => void;
}) {
  return (
    <div className="game-card" data-testid="gtp-trial">
      <p className="game-step">The product</p>
      <div className="game-product">
        <div className="game-product-name">{product.name}</div>
        {/* The price ANCHOR (manipulation) — shown ONLY for the server-assigned
            urgent arm. The calm/baseline arm never sees it. */}
        {anchorShown && (anchorLabel ?? product.anchorLabel) && (
          <div className="game-anchor" data-testid="gtp-anchor">
            <span className="game-anchor-was">Usually</span>{" "}
            <span className="game-anchor-price tnum">
              {anchorLabel ?? product.anchorLabel}
            </span>
          </div>
        )}
        <div className="game-price tnum" data-testid="gtp-price">
          {product.priceLabel}
        </div>
      </div>
      <p className="game-prompt">Would you buy it at this price?</p>
      {error && (
        <p className="field-error" data-testid="gtp-error" role="alert">
          Something went wrong. Please try again.
        </p>
      )}
      <div className="game-decide">
        <button
          className="btn btn-primary"
          disabled={submitting}
          onClick={() => onDecide(true)}
          data-testid="gtp-buy"
        >
          Buy
        </button>
        <button
          className="btn btn-ghost"
          disabled={submitting}
          onClick={() => onDecide(false)}
          data-testid="gtp-keep"
        >
          No, skip it
        </button>
      </div>
    </div>
  );
}

function Done({ bought }: { bought: boolean | null }) {
  const label = useMemo(
    () => (bought ? "You chose to buy." : "You chose to skip."),
    [bought],
  );
  return (
    <div className="game-card" data-testid="gtp-done">
      <h2 className="game-title">All done</h2>
      <p className="game-lede">{label} Thanks — your reward is on its way.</p>
    </div>
  );
}
