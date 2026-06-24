"use client";

import {
  COUNTER_INTUITION_BATTERY_ITEMS_V1,
  type BatteryItem,
  type LocalizedText,
  type TrueDirection,
} from "@senu/core/studio";
import type { StudioForm } from "../lib/studioSpec";

/**
 * Counter-Intuition Battery PER-ITEM PREVIEW (epic #98, build C/3). A READ-ONLY
 * list of the 6 hand-vetted curated items — each row shows the item's label/effect,
 * its CONTROL vs TREATMENT copy, and a `trueDirection` ground-truth chip. The items
 * are CODE-OWNED (the template's trust root) and are NOT user-editable in v1
 * (configurator-not-generator), so this is a faithful read of
 * `COUNTER_INTUITION_BATTERY_ITEMS_V1` (the same constant the validator + runtime
 * key on), never a second authoring surface.
 *
 * DESIGN §9: ink/neutral tokens only — the `trueDirection` chip is an ink chip, the
 * NOVEL (open) chip a warn/muted chip. Green (payout-green) is reserved for
 * confirmed participant money and is NEVER used here.
 */
export function BatteryItemsPreview({ form }: { form: StudioForm }) {
  const items = COUNTER_INTUITION_BATTERY_ITEMS_V1;
  const documented = items.filter((i) => i.trueDirection !== null).length;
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
          {items.length} items · {documented} documented ·{" "}
          {(control * 100).toFixed(0)}/{treatment} control/treatment
        </div>
      </div>

      <ul
        style={{ listStyle: "none", margin: 0, padding: 0 }}
        data-testid="battery-items-list"
      >
        {items.map((item) => (
          <ItemRow key={item.id} item={item} />
        ))}
      </ul>
    </div>
  );
}

/** One curated item row: the effect/label, its control vs treatment copy, and the
 * ground-truth direction chip. Read-only — the item is the template's trust root. */
function ItemRow({ item }: { item: BatteryItem }) {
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
          style={{ fontSize: 12, fontWeight: 600, color: "var(--senu-ink)" }}
        >
          {item.mechanism}
        </span>
        <DirectionChip direction={item.trueDirection} itemId={item.id} />
      </div>
      <div
        className="mono"
        style={{ fontSize: 9.5, color: "var(--senu-ink-faint)", marginTop: 1 }}
      >
        {item.id} · outcome “{item.outcomeField}”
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

/** The hand-vetted ground-truth direction chip. §9: an INK chip for a documented
 * direction ("treatment ↑" / "control ↑"), a warn/muted chip for a NOVEL (open)
 * item — never a green/lime fill. */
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
      style={{
        flex: "0 0 auto",
        fontSize: 9.5,
        padding: "2px 7px",
        borderRadius: "var(--senu-r-admin)",
        border: "1px solid var(--senu-hairline)",
        // §9: ink for documented, a muted warn ink for the open/novel item — no green.
        color: novel ? "var(--senu-warn)" : "var(--senu-ink)",
        background: "var(--senu-surface-sunk)",
        whiteSpace: "nowrap",
      }}
    >
      {label}
    </span>
  );
}
