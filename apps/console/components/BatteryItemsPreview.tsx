"use client";

import type { CSSProperties } from "react";
import {
  COUNTER_INTUITION_BATTERY_ITEMS_V1,
  type BatteryItem,
  type BatteryAbItem,
  type LocalizedText,
  type TrueDirection,
} from "@senu/core/studio";
import type { StudioForm } from "../lib/studioSpec";

/**
 * Counter-Intuition Battery PER-ITEM PREVIEW (epic #107, build D3/3). A READ-ONLY
 * list of the curated items, GROUPED into two honest buckets:
 *
 *   • SCORED  — the `kind === "ab"` mini-A/Bs that carry a hand-vetted
 *     `trueDirection` ground truth. Each row shows its CONTROL vs TREATMENT copy,
 *     a `mechanism` chip, AND a `trueDirection` chip.
 *   • FORWARD — the `kind === "preference"` elicitations that test NO hypothesis.
 *     Each row shows a single prompt + a `mechanism` chip. It carries NO
 *     `trueDirection` chip — the bucket header itself conveys "no ground truth".
 *
 * The items are CODE-OWNED (the template's trust root) and are NOT user-editable in
 * v1 (configurator-not-generator), so this is a faithful read of
 * `COUNTER_INTUITION_BATTERY_ITEMS_V1` (the same constant the validator + runtime
 * key on), never a second authoring surface.
 *
 * HONESTY: the battery is a DIRECTIONAL SIGN-CHECK, not validation — the export
 * labels it `directional_sign_check`, and the banner here says so. Only the scored
 * bucket has a predicted sign; the forward bucket is exploratory.
 *
 * DESIGN §9: ink/neutral tokens only — the mechanism + trueDirection chips are ink
 * chips, the NOVEL chip a warn/muted chip. Green (payout-green) is reserved for
 * confirmed participant money and is NEVER used here.
 */
export function BatteryItemsPreview({ form }: { form: StudioForm }) {
  const items = COUNTER_INTUITION_BATTERY_ITEMS_V1;
  const scored = items.filter((i): i is BatteryAbItem => i.kind === "ab");
  const forward = items.filter((i) => i.kind === "preference");
  // The per-item arm split mirrors the form's control share (treatment = remainder).
  const control = form.baselineShare;
  const treatment = Math.round((1 - control) * 100);
  return (
    <div className="form-card" data-testid="battery-items-preview">
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          marginBottom: 8,
        }}
      >
        <div className="section-label" style={{ margin: 0 }}>
          Curated items
        </div>
        <div
          className="mono tnum"
          style={{ fontSize: 10.5, color: "var(--senu-ink-faint)" }}
          data-testid="battery-items-summary"
        >
          {scored.length} scored · {forward.length} forward ·{" "}
          {(control * 100).toFixed(0)}/{treatment} control/treatment
        </div>
      </div>

      <div
        className="mono"
        data-testid="battery-honesty-note"
        style={{
          fontSize: 9.5,
          lineHeight: 1.5,
          color: "var(--senu-ink-faint)",
          marginBottom: 10,
        }}
      >
        Directional sign-check, not validation — only the scored bucket carries a
        predicted sign; the forward bucket is exploratory.
      </div>

      <Bucket
        testid="battery-bucket-scored"
        title="Scored"
        count={scored.length}
        note="predicted sign · Bonferroni family"
        items={scored}
        showDirection
      />
      <Bucket
        testid="battery-bucket-forward"
        title="Forward"
        count={forward.length}
        note="no ground truth · exploratory"
        items={forward}
        showDirection={false}
      />
    </div>
  );
}

/** One labelled bucket (Scored / Forward) with a count header + its item rows.
 * `showDirection` gates the trueDirection chip — Scored items show it, Forward
 * items never do (the header conveys "no ground-truth direction"). */
function Bucket({
  testid,
  title,
  count,
  note,
  items,
  showDirection,
}: {
  testid: string;
  title: string;
  count: number;
  note: string;
  items: BatteryItem[];
  showDirection: boolean;
}) {
  return (
    <section data-testid={testid} style={{ marginTop: 4 }}>
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 8,
          padding: "10px 0 4px",
          borderTop: "1px solid var(--senu-hairline)",
        }}
      >
        <span
          className="mono"
          style={{
            fontSize: 10.5,
            fontWeight: 600,
            color: "var(--senu-ink)",
            textTransform: "uppercase",
            letterSpacing: 0.4,
          }}
        >
          {title} ·{" "}
          <span className="tnum" data-testid={`${testid}-count`}>
            {count}
          </span>{" "}
          {count === 1 ? "item" : "items"}
        </span>
        <span
          className="mono"
          style={{ fontSize: 9.5, color: "var(--senu-ink-faint)" }}
        >
          {note}
        </span>
      </div>

      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {items.map((item) => (
          <ItemRow key={item.id} item={item} showDirection={showDirection} />
        ))}
      </ul>
    </section>
  );
}

/** One curated item row: the effect/label, its control vs treatment (or prompt)
 * copy, a mechanism chip, and — for SCORED items only — the ground-truth direction
 * chip. Read-only — the item is the template's trust root. */
function ItemRow({
  item,
  showDirection,
}: {
  item: BatteryItem;
  showDirection: boolean;
}) {
  return (
    <li
      data-testid={`battery-item-${item.id}`}
      style={{
        padding: "10px 0",
        borderBottom: "1px solid var(--senu-hairline)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <span
          className="mono"
          style={{ fontSize: 9.5, color: "var(--senu-ink-faint)", minWidth: 0 }}
        >
          {item.id} · outcome “{item.outcomeField}”
        </span>
        <div
          style={{
            display: "flex",
            gap: 6,
            flex: "0 0 auto",
            alignItems: "baseline",
          }}
        >
          <MechanismChip mechanism={item.mechanism} itemId={item.id} />
          {showDirection && item.kind === "ab" ? (
            <DirectionChip direction={item.trueDirection} itemId={item.id} />
          ) : null}
        </div>
      </div>

      <div style={{ display: "grid", gap: 4, marginTop: 6 }}>
        {item.kind === "ab" ? (
          <>
            <ArmCopy label="control" copy={item.controlCopy} />
            <ArmCopy label="treatment" copy={item.treatmentCopy} />
          </>
        ) : (
          <ArmCopy label="prompt" copy={item.copy} />
        )}
      </div>
    </li>
  );
}

/** One arm's copy line (control / treatment / prompt), with an ink role tag.
 * Renders the English copy; the participant-facing runtime (D2) selects the
 * locale — this read-only console preview shows the authoritative `en` text. */
function ArmCopy({ label, copy }: { label: string; copy: LocalizedText }) {
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
      <span
        className="mono"
        style={{
          flex: "0 0 auto",
          width: 64,
          fontSize: 9.5,
          color: "var(--senu-ink-faint)",
          textTransform: "uppercase",
          letterSpacing: 0.4,
          paddingTop: 1,
        }}
      >
        {label}
      </span>
      <span
        className="mono"
        style={{
          fontSize: 10.5,
          lineHeight: 1.5,
          color: "var(--senu-ink-muted)",
          whiteSpace: "pre-line",
          minWidth: 0,
        }}
      >
        {copy.en}
      </span>
    </div>
  );
}

/** Shared ink/neutral chip shell (§9): a hairline-bordered sunk pill. Used by both
 * the mechanism chip and the direction chip so they share one chip vocabulary. */
function chipStyle(tone: "ink" | "warn"): CSSProperties {
  return {
    flex: "0 0 auto",
    fontSize: 9.5,
    padding: "2px 7px",
    borderRadius: "var(--senu-r-admin)",
    border: "1px solid var(--senu-hairline)",
    // §9: ink for the documented case, a muted warn ink for the open/novel one — no green.
    color: tone === "warn" ? "var(--senu-warn)" : "var(--senu-ink)",
    background: "var(--senu-surface-sunk)",
    whiteSpace: "nowrap",
  };
}

/** The mechanism-class chip (e.g. `framing`, `sunk_cost`, `preference`). An ink
 * chip sharing the direction chip's vocabulary — documentation, not a money signal. */
function MechanismChip({
  mechanism,
  itemId,
}: {
  mechanism: string;
  itemId: string;
}) {
  return (
    <span
      data-testid={`mechanism-chip-${itemId}`}
      data-mechanism={mechanism}
      className="mono"
      style={chipStyle("ink")}
    >
      {mechanism}
    </span>
  );
}

/** The hand-vetted ground-truth direction chip — SCORED items only. §9: an INK chip
 * for a documented direction ("treatment ↑" / "control ↑") — never a green/lime fill.
 * (Forward preference items render no direction chip; their bucket header says so.) */
function DirectionChip({
  direction,
  itemId,
}: {
  direction: TrueDirection;
  itemId: string;
}) {
  const label =
    direction === "treatment_higher"
      ? "treatment ↑"
      : direction === "control_higher"
        ? "control ↑"
        : "novel — open";
  const novel = direction === null;
  return (
    <span
      data-testid={`direction-chip-${itemId}`}
      data-direction={direction ?? "novel"}
      className="mono"
      style={chipStyle(novel ? "warn" : "ink")}
    >
      {label}
    </span>
  );
}
