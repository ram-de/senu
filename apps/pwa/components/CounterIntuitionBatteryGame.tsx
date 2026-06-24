"use client";
import { useMemo, useState } from "react";
import type {
  BatteryComprehensionItem,
  BatteryItemView,
  BatteryPersonaItem,
} from "@senu/core";

/**
 * Counter-Intuition Battery native runtime (epic #98, build B/3) — the
 * participant-facing, spec-driven phone game. Mobile-first, instantly legible,
 * reusing the shared `.game-*` classes (NO console tokens).
 *
 * FLOW (the order is the contamination firewall — persona BEFORE any manipulation):
 *   intro → PERSONA (covariates, pre-battery) → COMPREHENSION check → the 6 ITEMS
 *   (in the SERVER-shuffled per-participant order, each rendered from its already-
 *   resolved arm copy + choices) → DONE.
 *
 * Each item's ARM is assigned SERVER-SIDE (this component only receives the
 * resolved copy + choices — never the arm name) and the completion is SIGNED
 * SERVER-SIDE at the submit route. The per-item choices never change the payout.
 */

type Phase = "intro" | "persona" | "comprehension" | "items" | "done";

export function CounterIntuitionBatteryGame({
  studyId,
  token,
  items,
  personaItems,
  comprehension,
}: {
  studyId: string;
  token: string;
  /** The SERVER-resolved per-item views, already in the participant's shuffled
   * order. Each carries the resolved arm's copy + choices — never the arm name. */
  items: BatteryItemView[];
  personaItems: BatteryPersonaItem[];
  comprehension: BatteryComprehensionItem;
}) {
  const [phase, setPhase] = useState<Phase>("intro");
  const [persona, setPersona] = useState<Record<string, string>>({});
  const [comprehensionChoice, setComprehensionChoice] = useState<string | null>(
    null,
  );
  // The chosen value per item id (recorded as the participant moves through).
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [index, setIndex] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const personaComplete = personaItems.every((it) => persona[it.id]);
  const current = items[index];

  function chooseItem(itemId: string, value: string) {
    setChoices((c) => ({ ...c, [itemId]: value }));
  }

  async function next(itemId: string, value: string) {
    const allChoices = { ...choices, [itemId]: value };
    setChoices(allChoices);
    if (index < items.length - 1) {
      setIndex((i) => i + 1);
      return;
    }
    // Last item — submit the whole battery. The server re-derives each item's arm
    // from the token; the browser holds no arm, no secret, no signature.
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/game/${studyId}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          persona,
          comprehensionChoice,
          outcomes: items.map((it) => ({
            item_id: it.id,
            value: allChoices[it.id],
          })),
        }),
      });
      const data = (await res.json()) as { ok?: boolean; reason?: string };
      if (!res.ok || !data.ok) {
        setError(data.reason ?? "submit_failed");
        setSubmitting(false);
        return;
      }
      setPhase("done");
      // Server CONFIRMED the completion (signed at the submit route) → tell the
      // Senu runner so it un-locks the finish CTA (#103). Posted ONLY now, never
      // before confirmation. The runner still polls (§8.1); this is the return cue.
      notifyParentCompleted();
    } catch {
      setError("network_error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main
      className="screen game"
      data-screen="game"
      data-testid="battery-game"
    >
      {phase === "intro" && <Intro onStart={() => setPhase("persona")} />}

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
          onNext={() => setPhase("items")}
        />
      )}

      {phase === "items" && current && (
        <ItemPhase
          key={current.id}
          item={current}
          position={index + 1}
          total={items.length}
          selected={choices[current.id] ?? null}
          onSelect={(v) => chooseItem(current.id, v)}
          onNext={(v) => next(current.id, v)}
          submitting={submitting}
          isLast={index === items.length - 1}
          error={error}
        />
      )}

      {phase === "done" && <Done />}
    </main>
  );
}

/**
 * Notify the embedding Senu runner the task is COMPLETE (#103). Called ONLY after a
 * server-confirmed submit, so the runner un-locks its finish CTA exactly on a real
 * completion (never prematurely). The runner only polls (the server stays the sole
 * payout authority, §8.1). A no-op when the game isn't framed.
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
    <div className="game-card" data-testid="battery-intro">
      <h1 className="game-title">A few quick choices</h1>
      <p className="game-lede">
        First a couple of questions about you, then six short scenarios — pick
        whatever feels right. About two minutes.
      </p>
      <button
        className="btn btn-primary"
        onClick={onStart}
        data-testid="battery-start"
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
  items: BatteryPersonaItem[];
  values: Record<string, string>;
  onChange: (id: string, value: string) => void;
  complete: boolean;
  onNext: () => void;
}) {
  return (
    <div className="game-card" data-testid="battery-persona">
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
        data-testid="battery-persona-next"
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
  item: BatteryComprehensionItem;
  choice: string | null;
  onChoose: (value: string) => void;
  onNext: () => void;
}) {
  return (
    <div className="game-card" data-testid="battery-comprehension">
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
        data-testid="battery-comprehension-next"
      >
        Continue
      </button>
    </div>
  );
}

function ItemPhase({
  item,
  position,
  total,
  selected,
  onSelect,
  onNext,
  submitting,
  isLast,
  error,
}: {
  item: BatteryItemView;
  position: number;
  total: number;
  selected: string | null;
  onSelect: (value: string) => void;
  onNext: (value: string) => void;
  submitting: boolean;
  isLast: boolean;
  error: string | null;
}) {
  return (
    <div className="game-card" data-testid={`battery-item-${item.id}`}>
      <p className="game-step">
        Scenario {position} of {total}
      </p>
      {/* The item copy is the SERVER-resolved arm's copy (control or treatment) —
          the client never knows which arm it is showing. */}
      <p className="game-prompt" style={{ whiteSpace: "pre-line" }}>
        {item.copy}
      </p>
      <div className="game-options">
        {item.choices.map((opt) => (
          <button
            type="button"
            key={opt.value}
            className={
              "game-option" + (selected === opt.value ? " is-selected" : "")
            }
            aria-pressed={selected === opt.value}
            onClick={() => onSelect(opt.value)}
            data-testid={`item-${item.id}-${opt.value}`}
          >
            {opt.label}
          </button>
        ))}
      </div>
      {error && (
        <p className="field-error" data-testid="battery-error" role="alert">
          Something went wrong. Please try again.
        </p>
      )}
      <button
        className="btn btn-primary"
        disabled={selected === null || submitting}
        onClick={() => selected !== null && onNext(selected)}
        data-testid={`battery-item-next-${item.id}`}
      >
        {isLast ? "Finish" : "Next"}
      </button>
    </div>
  );
}

function Done() {
  const label = useMemo(() => "Thanks — your reward is on its way.", []);
  return (
    <div className="game-card" data-testid="battery-done">
      <h2 className="game-title">All done</h2>
      <p className="game-lede">{label}</p>
    </div>
  );
}
