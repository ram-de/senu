"use client";

import { useState } from "react";

/**
 * New study form (build #5, DESIGN §7.1). Posts to /api/operator/studies which
 * validates, converts ₹→paise, and inserts the study (+ ensures the shared
 * ledger accounts). Operator-gated by middleware; the page is a client form.
 *
 * Mode A arm contract (DESIGN §7.3): for experiments the operator declares the
 * arm field name + the comma-separated allowed values the task reports back.
 */
export default function NewStudyPage() {
  const [mode, setMode] = useState<"data_collection" | "experiment">(
    "data_collection",
  );
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setErrors([]);
    const fd = new FormData(e.currentTarget);
    const armValuesRaw = String(fd.get("armValues") ?? "").trim();
    const targetRaw = String(fd.get("targetCompletions") ?? "").trim();
    const bonusRaw = String(fd.get("bonusRupees") ?? "").trim();
    const behaviorSchemaRaw = String(fd.get("behaviorSchemaId") ?? "").trim();
    const body = {
      name: String(fd.get("name") ?? ""),
      title: String(fd.get("title") ?? ""),
      mode,
      taskUrl: String(fd.get("taskUrl") ?? ""),
      priceRupees: Number(fd.get("priceRupees") ?? 0),
      // Optional behavior schema (codebook) — omit when blank so the study has
      // no envelope export bound; the API rejects an unregistered id.
      ...(behaviorSchemaRaw ? { behaviorSchemaId: behaviorSchemaRaw } : {}),
      // Optional effort-bonus (build #7) — omit when blank so the API defaults
      // it to 0 (a base-only study), same discipline as the budget cap below.
      ...(bonusRaw ? { bonusRupees: Number(bonusRaw) } : {}),
      minTimeS: Number(fd.get("minTimeS") ?? 0),
      // Optional budget cap — omit the field entirely when blank (= uncapped).
      ...(targetRaw ? { targetCompletions: Number(targetRaw) } : {}),
      hmacSecretRef: String(fd.get("hmacSecretRef") ?? ""),
      ...(mode === "experiment"
        ? {
            armField: String(fd.get("armField") ?? ""),
            armValues: armValuesRaw
              ? armValuesRaw.split(",").map((v) => v.trim()).filter(Boolean)
              : [],
          }
        : {}),
    };
    const res = await fetch("/api/operator/studies", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.ok) {
      window.location.href = `/studies/${json.study.id}`;
      return;
    }
    setErrors(json?.errors ?? ["Could not create the study."]);
    setBusy(false);
  }

  return (
    <div className="console">
      <main className="main" style={{ gridColumn: "1 / -1" }}>
        <div className="main-head">
          <div className="h1">
            New study <span className="sub">create a study + its payout</span>
          </div>
          <a href="/studies" className="btn">
            ← Studies
          </a>
        </div>

        <form className="form-card" onSubmit={submit}>
          {errors.length > 0 && (
            <div className="form-err">
              {errors.map((e, i) => (
                <div key={i}>{e}</div>
              ))}
            </div>
          )}

          <div className="field">
            <label htmlFor="name">Internal name</label>
            <input id="name" name="name" placeholder="Split the Loot" required />
          </div>
          <div className="field">
            <label htmlFor="title">Participant title (optional)</label>
            <input id="title" name="title" placeholder="defaults to name" />
          </div>

          <div className="field">
            <label htmlFor="mode">Study type</label>
            <select
              id="mode"
              name="mode"
              value={mode}
              onChange={(e) =>
                setMode(e.target.value as "data_collection" | "experiment")
              }
            >
              <option value="data_collection">Data collection (one condition)</option>
              <option value="experiment">Experiment (A/B / multi-arm)</option>
            </select>
          </div>

          {mode === "experiment" && (
            <div className="form-row">
              <div className="field">
                <label htmlFor="armField">Arm field</label>
                <input id="armField" name="armField" placeholder="arm" />
                <div className="hint">
                  the field your task reports back to identify which arm a
                  participant saw
                </div>
              </div>
              <div className="field">
                <label htmlFor="armValues">Allowed values</label>
                <input id="armValues" name="armValues" placeholder="A, B" />
                <div className="hint">comma-separated</div>
              </div>
            </div>
          )}

          <div className="field">
            <label htmlFor="taskUrl">Task URL (BYO)</label>
            <input
              id="taskUrl"
              name="taskUrl"
              type="url"
              placeholder="https://decisionlab.click/split-the-loot"
              required
            />
          </div>

          <div className="form-row">
            <div className="field">
              <label htmlFor="priceRupees">Base per-completion payout (₹)</label>
              <input
                id="priceRupees"
                name="priceRupees"
                type="number"
                step="1"
                min="1"
                placeholder="30"
                required
              />
              <div className="hint">
                released automatically on every clean completion.
              </div>
            </div>
            <div className="field">
              <label htmlFor="bonusRupees">Effort-bonus (₹, optional)</label>
              <input
                id="bonusRupees"
                name="bonusRupees"
                type="number"
                step="1"
                min="0"
                placeholder="0 = base only"
              />
              <div className="hint">
                an extra leg released only on a clean, quality-passing
                completion; withheld for your review on a flagged one.
              </div>
            </div>
          </div>

          <div className="form-row">
            <div className="field">
              <label htmlFor="minTimeS">Min time-on-task (s)</label>
              <input
                id="minTimeS"
                name="minTimeS"
                type="number"
                step="1"
                min="0"
                placeholder="60"
                defaultValue={0}
              />
            </div>
            <div className="field">
              <label htmlFor="targetCompletions">
                Target completions (optional)
              </label>
              <input
                id="targetCompletions"
                name="targetCompletions"
                type="number"
                step="1"
                min="1"
                placeholder="leave blank = uncapped"
              />
              <div className="hint">
                budget cap — verified completions stop at this target audience
                size; budget = target × payout. Blank means no cap.
              </div>
            </div>
          </div>

          <div className="field">
            <label htmlFor="hmacSecretRef">HMAC secret ref</label>
            <input
              id="hmacSecretRef"
              name="hmacSecretRef"
              placeholder="SPLIT_THE_LOOT_HMAC"
              required
            />
            <div className="hint">
              name of the environment variable that holds this study's HMAC
              secret — the secret itself is never stored in the database.
            </div>
          </div>

          <div className="field">
            <label htmlFor="behaviorSchemaId">Behavior schema id</label>
            <input
              id="behaviorSchemaId"
              name="behaviorSchemaId"
              placeholder="split_the_loot.v1"
            />
            <div className="hint">
              the registered export codebook for this task type — enables the
              senu.export.v1 behavior export. Blank means panel (CSV) export
              only. Must be a registered schema id.
            </div>
          </div>

          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Creating…" : "Create study"}
          </button>
        </form>
      </main>
    </div>
  );
}
