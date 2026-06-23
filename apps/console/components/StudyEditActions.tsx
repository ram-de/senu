"use client";

import { useState } from "react";

/**
 * The operator study EDIT + DELETE controls (#68), wired to the operator-gated
 * PATCH / DELETE API. The integrity gate is enforced SERVER-SIDE (keyed on the
 * study's completion count); this form mirrors it in the UI for affordance only:
 *
 *  - With ≥1 completion the FROZEN inputs (mode, task URL, price, bonus, arm
 *    contract, min-time) are disabled with a hint, and `targetCompletions` is
 *    raise-only (min = the completed count). Only name/title (and a cap raise)
 *    can be edited. The DELETE control is hidden — real data + payouts exist.
 *  - With 0 completions every field is editable AND the study is deletable.
 *
 * Money figures are ₹ INK inputs — never payout-green (DESIGN §9: green is
 * confirmed participant money only). Matches StudyLockActions' client-component
 * + fetch + reload-on-success pattern.
 */

interface StudyEditFields {
  id: string;
  name: string;
  title: string;
  mode: "data_collection" | "experiment";
  taskUrl: string;
  /** Base per-completion payout in integer paise (A3). */
  pricePaise: string;
  /** Effort-bonus in integer paise. */
  bonusPaise: string;
  armField: string | null;
  armValues: string[] | null;
  minTimeS: number;
  targetCompletions: number | null;
}

/** paise (decimal string) → a ₹ number for the form input (display only). */
function paiseToRupees(paise: string): number {
  return Number(BigInt(paise)) / 100;
}

export function StudyEditActions({
  study,
  completions,
  liveAttempts = 0,
}: {
  study: StudyEditFields;
  /** Verified completion count — the integrity gate's key. */
  completions: number;
  /**
   * Live-issued attempts (a participant mid-task). The server freezes the
   * task/money/arm terms while any attempt is in flight even at 0 completions,
   * so the form must disable them too. Delete stays allowed — it cleans up the
   * live attempts. (Common-case mirror of the gate; a ~10-min grace sliver may
   * diverge, where the server stays authoritative and rejects with frozen_field.)
   */
  liveAttempts?: number;
}) {
  const hasData = completions >= 1;
  // Term fields freeze on collected data OR an in-flight attempt; the cap and
  // cosmetic fields never freeze for live attempts (cap is raise-only on data).
  const fieldsFrozen = hasData || liveAttempts > 0;
  // Delete is a 0-completion affordance, independent of live attempts.
  const deletable = !hasData;
  // Raise-only floor for the cap once data exists: never below what's been
  // collected AND never below the current cap (resolveStudyUpdate rejects any
  // decrease). Floors the number input so the browser blocks an invalid value
  // before the operator submits and the server bounces it.
  const capFloor = Math.max(study.targetCompletions ?? 1, completions);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  // Track the LIVE selected mode (not the original prop) so switching a
  // 0-completion study to "Experiment" immediately reveals the arm inputs.
  const [mode, setMode] = useState<StudyEditFields["mode"]>(study.mode);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const fd = new FormData(e.currentTarget);

    // Always-editable cosmetic fields.
    const body: Record<string, unknown> = {
      name: String(fd.get("name") ?? "").trim(),
      title: String(fd.get("title") ?? "").trim(),
    };

    // targetCompletions: present unless blank. Blank = clear the cap (server
    // refuses a clear after ≥1 completion via the raise-only gate).
    const targetRaw = String(fd.get("targetCompletions") ?? "").trim();
    body.targetCompletions = targetRaw ? Number(targetRaw) : null;

    // Frozen fields are sent ONLY when the study is still fully editable (no
    // data AND no in-flight attempt); otherwise they're omitted entirely so an
    // idempotent resend can never trip the server's frozen-field rejection.
    if (!fieldsFrozen) {
      body.mode = String(fd.get("mode") ?? study.mode);
      body.taskUrl = String(fd.get("taskUrl") ?? "").trim();
      body.priceRupees = Number(fd.get("priceRupees") ?? 0);
      const bonusRaw = String(fd.get("bonusRupees") ?? "").trim();
      if (bonusRaw) body.bonusRupees = Number(bonusRaw);
      body.minTimeS = Number(fd.get("minTimeS") ?? 0);
      if (body.mode === "experiment") {
        body.armField = String(fd.get("armField") ?? "").trim();
        const armValuesRaw = String(fd.get("armValues") ?? "").trim();
        body.armValues = armValuesRaw
          ? armValuesRaw.split(",").map((v) => v.trim()).filter(Boolean)
          : [];
      }
    }

    const res = await fetch(`/api/operator/studies/${study.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.ok) {
      setMsg("saved");
      setTimeout(() => window.location.reload(), 600);
      return;
    }
    const reason =
      (json?.errors && json.errors.join("; ")) || json?.reason || res.status;
    setMsg(`failed (${reason})`);
    setBusy(false);
  }

  async function remove() {
    if (
      !window.confirm(
        "Delete this study? It has no completions, so this permanently removes it (and any live-issued attempts / queued alerts). This cannot be undone.",
      )
    ) {
      return;
    }
    setBusy(true);
    setMsg(null);
    const res = await fetch(`/api/operator/studies/${study.id}`, {
      method: "DELETE",
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.ok) {
      window.location.href = "/studies";
      return;
    }
    setMsg(`delete failed (${json?.reason ?? res.status})`);
    setBusy(false);
  }

  const isExperiment = mode === "experiment";

  return (
    <form className="form-card" onSubmit={submit} data-testid="study-edit-form">
      {msg && (
        <div className="hint" data-testid="study-edit-msg">
          {msg}
        </div>
      )}

      {fieldsFrozen && (
        <div className="hint" data-testid="study-edit-frozen-note">
          {hasData ? (
            <>
              This study has {completions} completion
              {completions === 1 ? "" : "s"}. To protect collected data and the
              payouts already promised, the task, money, and arm configuration
              are frozen — only the name, title, and a higher target can be
              changed.
            </>
          ) : (
            <>
              {liveAttempts} participant{liveAttempts === 1 ? " is" : "s are"}{" "}
              currently doing this task. The task, money, and arm configuration
              are frozen until {liveAttempts === 1 ? "it completes" : "they all"}{" "}
              {liveAttempts === 1 ? "or expires" : "complete or expire"} — only
              the name, title, and target can be changed. You can still delete
              the study (this also voids the in-flight attempt
              {liveAttempts === 1 ? "" : "s"}).
            </>
          )}
        </div>
      )}

      <div className="field">
        <label htmlFor="edit-name">Internal name</label>
        <input id="edit-name" name="name" defaultValue={study.name} required />
      </div>
      <div className="field">
        <label htmlFor="edit-title">Participant title</label>
        <input
          id="edit-title"
          name="title"
          defaultValue={study.title}
          required
        />
      </div>

      <div className="field">
        <label htmlFor="edit-mode">Study type</label>
        <select
          id="edit-mode"
          name="mode"
          value={mode}
          onChange={(e) => setMode(e.target.value as StudyEditFields["mode"])}
          disabled={fieldsFrozen}
        >
          <option value="data_collection">
            Data collection (one condition)
          </option>
          <option value="experiment">Experiment (A/B / multi-arm)</option>
        </select>
      </div>

      {isExperiment && (
        <div className="form-row">
          <div className="field">
            <label htmlFor="edit-armField">Arm field</label>
            <input
              id="edit-armField"
              name="armField"
              defaultValue={study.armField ?? ""}
              disabled={fieldsFrozen}
            />
          </div>
          <div className="field">
            <label htmlFor="edit-armValues">Allowed values</label>
            <input
              id="edit-armValues"
              name="armValues"
              defaultValue={(study.armValues ?? []).join(", ")}
              disabled={fieldsFrozen}
            />
            <div className="hint">comma-separated</div>
          </div>
        </div>
      )}

      <div className="field">
        <label htmlFor="edit-taskUrl">Task URL</label>
        <input
          id="edit-taskUrl"
          name="taskUrl"
          type="url"
          defaultValue={study.taskUrl}
          disabled={fieldsFrozen}
          required={!fieldsFrozen}
        />
      </div>

      <div className="form-row">
        <div className="field">
          {/* ₹ money input — INK, never payout-green (§9). */}
          <label htmlFor="edit-priceRupees">
            Base per-completion payout (₹)
          </label>
          <input
            id="edit-priceRupees"
            name="priceRupees"
            type="number"
            step="1"
            min="1"
            defaultValue={paiseToRupees(study.pricePaise)}
            disabled={fieldsFrozen}
            required={!fieldsFrozen}
          />
        </div>
        <div className="field">
          <label htmlFor="edit-bonusRupees">Effort-bonus (₹)</label>
          <input
            id="edit-bonusRupees"
            name="bonusRupees"
            type="number"
            step="1"
            min="0"
            defaultValue={paiseToRupees(study.bonusPaise)}
            disabled={fieldsFrozen}
          />
        </div>
      </div>

      <div className="form-row">
        <div className="field">
          <label htmlFor="edit-minTimeS">Min time-on-task (s)</label>
          <input
            id="edit-minTimeS"
            name="minTimeS"
            type="number"
            step="1"
            min="0"
            defaultValue={study.minTimeS}
            disabled={fieldsFrozen}
          />
        </div>
        <div className="field">
          <label htmlFor="edit-targetCompletions">Target completions</label>
          <input
            id="edit-targetCompletions"
            name="targetCompletions"
            type="number"
            step="1"
            // Raise-only after data exists: never below the collected count or
            // the current cap (whichever is higher).
            min={hasData ? capFloor : 1}
            defaultValue={study.targetCompletions ?? ""}
            placeholder="blank = uncapped"
          />
          <div className="hint">
            {hasData
              ? `raise-only — cannot drop below ${capFloor}`
              : "budget cap; blank = uncapped"}
          </div>
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Save changes"}
        </button>
        {/* Delete is offered ONLY when the study has zero completions; with data
            it's hidden (the server refuses it). Live attempts do NOT hide it —
            delete cleans them up. */}
        {deletable && (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={remove}
            data-testid="study-delete-btn"
          >
            Delete study
          </button>
        )}
      </div>
    </form>
  );
}
