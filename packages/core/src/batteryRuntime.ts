/**
 * Counter-Intuition Battery — the CONFIGURABLE RUNTIME helpers (epic #98, build
 * B/3). The pure, IO-free half of the spec-driven battery game, mirroring
 * `gameRuntime.ts` for the single-outcome path but for a MULTI-ITEM study:
 *
 *   1. the PRE-BATTERY persona items + comprehension item the participant answers
 *      BEFORE any item is shown (the contamination firewall, §11 / build #7);
 *   2. the SERVER-SIDE, PER-ITEM arm assignment (`assignBatteryItemArm`) —
 *      deterministic given (seed, item id), NEVER chosen client-side (the §7.3 /
 *      startTask discipline applied independently per item), plus the
 *      per-participant item SHUFFLE (`shuffleBatteryItems`, seed-derived);
 *   3. the completion BEHAVIOR PAYLOAD (`buildBatteryPayload`) the existing S2S
 *      HMAC webhook (`verifyCompletion`) verifies and pays on — projected at
 *      export through `COUNTER_INTUITION_BATTERY_V2` (`exportEnvelope.ts`).
 *
 * It is ADDED ALONGSIDE the single-outcome path — `gameRuntime.ts` is untouched and
 * the single-outcome Guess-the-Price study stays byte-identical. The HMAC SIGNING
 * itself lives at the PWA submit route (server edge); this module only builds the
 * exact bytes that get signed, so the canonical payload matches `verifyCompletion`
 * and the per-item payload matches the battery export schema's source paths
 * (`persona.*`, `items.<id>.arm`, `items.<id>.outcome`) field-for-field.
 */

import { createHash } from "node:crypto";
import type {
  BatteryItem,
  BatteryChoice,
  BatteryStudySpec,
} from "./battery.js";
import { localized } from "./battery.js";
import { COUNTER_INTUITION_BATTERY_ITEMS_V1 } from "./templates.js";

// ---------------------------------------------------------------------------
// Persona + comprehension items — the PRE-BATTERY block (firewall before items)
// ---------------------------------------------------------------------------

/**
 * One persona covariate item the participant answers BEFORE the battery items.
 * The `id` is the payload key (so the export schema's `persona.<id>` source path
 * resolves), and `options` are the EXACT allow-listed values the
 * `COUNTER_INTUITION_BATTERY_V2` behavior schema accepts — a value outside
 * `options` would be dropped at export (`sanitizeBehavior`), so the runtime only
 * ever offers these. (Structurally identical to `PersonaItem` in `gameRuntime.ts`,
 * declared separately so the battery block can evolve independently.)
 */
export interface BatteryPersonaItem {
  /** The payload key under `persona.<id>` (matches the export schema source). */
  id: string;
  /** The participant-facing prompt. */
  prompt: string;
  /** The allow-listed answer values + their participant-facing labels. */
  options: { value: string; label: string }[];
}

/**
 * The Counter-Intuition Battery persona block — collected BEFORE any item so the
 * covariates are measured independent of the manipulations (§11 firewall). The ids
 * + option values are EXACTLY the `COUNTER_INTUITION_BATTERY_V2` covariate
 * allow-lists (`exportEnvelope.ts`): `risk_appetite`, `shopping_frequency`,
 * `language_preference`. A change here MUST stay in lockstep with that schema or
 * the value is silently dropped at export (the test cross-checks this).
 */
export const COUNTER_INTUITION_BATTERY_PERSONA_ITEMS: readonly BatteryPersonaItem[] =
  [
    {
      id: "risk_appetite",
      prompt: "When you spend money, how much risk are you comfortable with?",
      options: [
        { value: "low", label: "I play it safe" },
        { value: "medium", label: "Somewhere in between" },
        { value: "high", label: "I take chances" },
      ],
    },
    {
      id: "shopping_frequency",
      prompt: "How often do you shop online?",
      options: [
        { value: "rarely", label: "Rarely" },
        { value: "sometimes", label: "Sometimes" },
        { value: "often", label: "Often" },
      ],
    },
    {
      id: "language_preference",
      prompt: "Which language do you prefer for offers and tasks?",
      options: [
        { value: "english", label: "English" },
        { value: "tamil", label: "Tamil" },
        { value: "bilingual", label: "Both (bilingual)" },
      ],
    },
  ] as const;

/** The set of valid values per persona item id (for server-side validation). */
export const COUNTER_INTUITION_BATTERY_PERSONA_ALLOW: Readonly<
  Record<string, readonly string[]>
> = Object.freeze(
  Object.fromEntries(
    COUNTER_INTUITION_BATTERY_PERSONA_ITEMS.map((item) => [
      item.id,
      item.options.map((o) => o.value),
    ]),
  ),
);

/** The comprehension check shown BEFORE the items (the build #7 gate). A single
 * unambiguous question with one correct option; `correctValue` is graded
 * server-side and the result rides the completion as the `attention` flag. (Same
 * `ComprehensionItem` shape as `gameRuntime.ts`, re-declared so the two task types
 * stay independent.) */
export interface BatteryComprehensionItem {
  prompt: string;
  options: { value: string; label: string }[];
  correctValue: string;
}

export const COUNTER_INTUITION_BATTERY_COMPREHENSION: BatteryComprehensionItem = {
  prompt: "In this task, what will you be doing?",
  options: [
    {
      value: "choose",
      label: "Making a quick choice on each of several short scenarios",
    },
    { value: "rate", label: "Rating how much you like a single product" },
    { value: "watch", label: "Watching a video to the end" },
  ],
  correctValue: "choose",
};

// ---------------------------------------------------------------------------
// Server-side, deterministic PER-ITEM arm assignment (NEVER client-chosen — §7.3)
// ---------------------------------------------------------------------------

/** The two role-named arms every battery item is randomized between (§11):
 * `control` IS the baseline, `treatment` IS the manipulation. */
export type BatteryArm = "control" | "treatment";

/**
 * The CONSTANT top-level completion arm a battery completion is signed under. A
 * battery is a MULTI-item study with no single headline arm — each item carries its
 * own per-item arm in the payload (`items.<id>.arm`). The `verifyCompletion`
 * authority still requires the experiment-mode `arm` to be in the study's
 * `armValues`; rather than inventing a fake headline arm, a battery study declares
 * `armValues: ["battery"]` and signs every completion under this constant. The
 * per-item randomization that actually matters lives in the payload, where Sidira
 * reads it as one `ab_outcome` block per item.
 */
export const BATTERY_TOP_LEVEL_ARM = "battery";

/** The exact `armValues` a battery study row declares so the constant top-level
 * arm validates under `verifyCompletion`'s experiment-mode arm check. */
export const BATTERY_ARM_VALUES: readonly string[] = [BATTERY_TOP_LEVEL_ARM];

/**
 * Deterministically assign THIS participant's arm for ONE battery item, using
 * `(seed, itemId)` as the only entropy. SERVER-SIDE ONLY (the caller passes the
 * server-known attempt token as the seed — the browser can never influence the
 * assignment). Each item is independent: the seed is namespaced by the item id, so
 * two items under the same token are randomized independently (not correlated).
 *
 * Method: hash `${seed}:${itemId}` to a uniform u ∈ [0, 1), then split at the
 * control weight (the allocation is index-aligned to `[control, treatment]`). With
 * the default 50/50 allocation `u < 0.5` ⇒ control, else treatment.
 *
 * DETERMINISM: the same `(seed, itemId, allocation)` always yields the same arm —
 * so the arm the runner shows the participant for the item and the arm the
 * completion is signed under are one value, computed once on the server.
 */
export function assignBatteryItemArm(
  seed: string,
  itemId: string,
  controlWeight = 0.5,
): BatteryArm {
  const u = seedToUnitInterval(`${seed}:${itemId}`);
  return u < controlWeight ? "control" : "treatment";
}

/**
 * The per-participant SHUFFLE of the battery's items, deterministic given `seed`
 * (the attempt token) so a reload renders the SAME order — but each participant
 * sees an independent permutation (the seed differs per attempt). A
 * Fisher–Yates shuffle whose swap indices are drawn from per-position seed hashes,
 * so it is pure + reproducible. Order randomization controls position/fatigue
 * effects across the battery without touching per-item arm assignment.
 */
export function shuffleBatteryItems<T extends { id: string }>(
  items: readonly T[],
  seed: string,
): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    // A fresh uniform per position, namespaced so it is independent of the
    // per-item arm draws (which use `${seed}:${itemId}`).
    const u = seedToUnitInterval(`${seed}:shuffle:${i}`);
    const j = Math.floor(u * (i + 1));
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

/** Hash `seed` (SHA-256) into a uniform double in [0, 1). Takes the top 52 bits
 * of the digest so the value spans the full mantissa without bias. (Same method as
 * `gameRuntime.ts`'s arm assignment, so the two paths randomize identically.) */
function seedToUnitInterval(seed: string): number {
  const digest = createHash("sha256").update(seed).digest();
  let acc = 0;
  for (let i = 0; i < 7; i++) {
    acc = acc * 256 + digest[i]!;
  }
  return acc / 2 ** 56;
}

// ---------------------------------------------------------------------------
// The per-item resolved view the runner renders (arm-specific copy + choices)
// ---------------------------------------------------------------------------

/**
 * The view-model the battery route's server component hands the client for ONE
 * item: the ALREADY-RESOLVED control-or-treatment copy + that arm's choices. The
 * arm NAME does NOT cross to the client (the participant can't infer which
 * condition they're in); only the resolved copy + choices do. The arm name only
 * appears in the signed completion, re-derived server-side at submit.
 */
export interface BatteryItemView {
  /** The item id (stable; the export keys on it). */
  id: string;
  /** The resolved copy for the participant's server-assigned arm. */
  copy: string;
  /** The resolved choice set for the participant's server-assigned arm. */
  choices: { label: string; value: string }[];
}

/** Resolve ONE item to the participant's server-assigned arm's copy + choices,
 * with bilingual copy resolved to a display string for `lang` (default `en`; the
 * Tamil draft falls back to `en` when absent — see `LocalizedText`).
 *
 * For a SCORED (AB) item: per-arm copy + per-arm choice sets
 * (`controlChoices`/`treatmentChoices`) override the shared `choices` when present
 * (e.g. the decoy's treatment-only dominated option), so a control participant
 * never sees a treatment-only option (codex P2). For a FORWARD (preference) item:
 * there are no arms — the single `copy`/`choices` is used regardless of `arm`. */
export function resolveBatteryItemView(
  item: BatteryItem,
  arm: BatteryArm,
  lang: "en" | "ta" = "en",
): BatteryItemView {
  const render = (cs: BatteryChoice[]) =>
    cs.map((c) => ({ label: localized(c.label, lang), value: c.value }));
  if (item.kind === "preference") {
    // No arms — a preference item ignores the assigned arm.
    return { id: item.id, copy: localized(item.copy, lang), choices: render(item.choices) };
  }
  const copy = localized(
    arm === "treatment" ? item.treatmentCopy : item.controlCopy,
    lang,
  );
  const perArm =
    arm === "treatment" ? item.treatmentChoices : item.controlChoices;
  return { id: item.id, copy, choices: render(perArm ?? item.choices) };
}

/** The allowed choice VALUES for an item under a server-assigned arm — the
 * server-side allow-list a submitted value is validated against (a value not in
 * this set is rejected, so a direct POST can't record an off-menu outcome). */
export function batteryItemAllowedValues(
  item: BatteryItem,
  arm: BatteryArm,
): string[] {
  return resolveBatteryItemView(item, arm).choices.map((c) => c.value);
}

/**
 * Resolve the FULL battery for a participant: each item assigned an arm
 * server-side (seeded by token + item id), each item's view resolved to that arm,
 * and the whole list shuffled into the participant's per-attempt order. Returns the
 * SHUFFLED views the client renders — the arm names stay server-side. The submit
 * path re-derives each arm from the same `(token, itemId)`, so the order the
 * client renders never affects scoring.
 *
 * Copy resolves through `localized(text, lang)` with `en` as the AUTHORITATIVE
 * fallback (default `en`; `ta` is a DRAFT translation that falls back to `en` when
 * absent — see `LocalizedText`). `lang` is PARAMETERIZED so a real per-participant
 * locale source can wire in later; today there is none (the PWA splash language is a
 * client UI choice, not persisted to the session), so callers default to `en`.
 */
export function resolveBatteryViews(
  spec: BatteryStudySpec,
  token: string,
  lang: "en" | "ta" = "en",
): BatteryItemView[] {
  const controlWeight = spec.randomization.allocation[0] ?? 0.5;
  const views = spec.items.map((item) =>
    resolveBatteryItemView(
      item,
      assignBatteryItemArm(token, item.id, controlWeight),
      lang,
    ),
  );
  return shuffleBatteryItems(views, token);
}

// ---------------------------------------------------------------------------
// Completion payload — the bytes the S2S HMAC webhook verifies + pays on
// ---------------------------------------------------------------------------

/**
 * The choice VALUE that means "the item's measured binary outcome is TRUE" —
 * keyed by item id. Each battery item records a binary `outcome`
 * (`items.<id>.outcome`, boolean); this maps the participant's CHOSEN value onto
 * that boolean, so `outcome = (chosenValue === BATTERY_OUTCOME_TRUE_VALUES[id])`.
 *
 * This measurement semantics lives in the RUNTIME (not the `BatteryItem` spec,
 * which is the template's VERBATIM-locked trust root — adding a field there would
 * break the curated-item check). The "true" value is the option that realizes the
 * item's `outcomeField` (battery v2 ids/values):
 *   - decoy_app_plan / chose_target_plan → "plan_299_2gb" (the ₹299/2GB target)
 *   - attribute_framing / chose_namkeen  → "namkeen"
 *   - ratio_bias / chose_worse_odds      → "raffle_b" (the 9% raffle)
 *   - sunk_cost / chose_go               → "go"
 *   - payout_format / chose_recharge     → "recharge"  (forward preference)
 *   - language_choice / chose_tamil      → "tamil"     (forward preference)
 * For a SCORED item both arms share the same outcome semantics (the decoy's
 * treatment-only `plan_299_1_5gb` is never the measured option, so it maps to
 * `false`). FORWARD preference items map their chosen value to a binary outcome the
 * same way, but carry NO arm.
 */
export const BATTERY_OUTCOME_TRUE_VALUES: Readonly<Record<string, string>> =
  Object.freeze({
    decoy_app_plan: "plan_299_2gb",
    attribute_framing: "namkeen",
    ratio_bias: "raffle_b",
    sunk_cost: "go",
    payout_format: "recharge",
    language_choice: "tamil",
  });

/** Map a participant's chosen value for an item onto the item's binary outcome:
 * true iff the chosen value is the item's measured "positive" option. An unknown
 * item id ⇒ false (never throws — the caller validates the value is on the arm's
 * allow-list first). */
export function batteryItemOutcome(itemId: string, chosenValue: string): boolean {
  return BATTERY_OUTCOME_TRUE_VALUES[itemId] === chosenValue;
}

/** The ids of the curated FORWARD (preference) items — the trust-root catalog's
 * `kind: "preference"` items. A preference item has NO condition, so the v2 export
 * schema declares no `<id>.arm` path for it; `buildBatteryPayload` strips any arm a
 * caller supplies for these ids (defense-in-depth, so the payload contract holds
 * even if a caller maps every item through `assignBatteryItemArm`). */
const BATTERY_PREFERENCE_ITEM_IDS: ReadonlySet<string> = new Set(
  COUNTER_INTUITION_BATTERY_ITEMS_V1.filter(
    (i) => i.kind === "preference",
  ).map((i) => i.id),
);

/** A validated persona profile (covariate values) collected pre-battery. */
export type BatteryPersona = Record<string, string>;

/** One item's recorded result for the payload: the binary outcome (true ⇒ the
 * participant chose the item's measured option), plus — for a SCORED (AB) item —
 * the server-assigned arm. A FORWARD (preference) item carries NO arm (it has no
 * condition); `arm` is `undefined` and is OMITTED from the payload, matching the
 * `counter_intuition_battery.v2` export schema (which declares `<id>.outcome` only,
 * no `<id>.arm`, for preference items). */
export interface BatteryItemResult {
  id: string;
  /** The server-assigned arm — present for AB items, `undefined` for preference. */
  arm?: BatteryArm | undefined;
  /** The binary outcome the item is measured on (`items.<id>.outcome`). */
  outcome: boolean;
}

/**
 * Build the Counter-Intuition Battery BEHAVIOR PAYLOAD — the jsonb the completion
 * carries, projected at export through `COUNTER_INTUITION_BATTERY_V2`
 * (`exportEnvelope.ts`). The shape MUST match that schema's source paths exactly:
 *   - `persona.<id>` for each covariate (string allow-listed),
 *   - `items.<id>.arm` for each SCORED (AB) item (string allow-listed
 *     `control`/`treatment`) — OMITTED for a preference item (no condition),
 *   - `items.<id>.outcome` for each item (boolean),
 *   - `reason` (optional free text — EXCLUDED at export, recorded as a redaction).
 *
 * Each AB item's `arm` is carried VERBATIM so the export reflects the actual
 * assignment; "which arm is control" is the role name itself (§11), never inferred.
 * A FORWARD (preference) item carries NO `arm` (its `BatteryItemResult.arm` is
 * `undefined`), so the emitted block is `{ outcome }` only — matching the
 * `counter_intuition_battery.v2` export schema, which declares no `<id>.arm` path
 * for preference items. The per-item choices NEVER change ₹ (payout firewall — the
 * study's flat price).
 */
export function buildBatteryPayload(input: {
  persona: BatteryPersona;
  items: BatteryItemResult[];
  /** Optional free-text reason — excluded at export by default (A7 §6). */
  reason?: string;
}): Record<string, unknown> {
  const items: Record<string, { arm?: BatteryArm; outcome: boolean }> = {};
  for (const it of input.items) {
    // A preference item has no arm — omit the `arm` key entirely so the payload
    // matches the v2 export schema (`<id>.outcome` only, no `<id>.arm`). The arm is
    // dropped when it is `undefined` AND, defensively, for any KNOWN preference item
    // id (so a caller that maps every item through `assignBatteryItemArm` can never
    // leak `items.<preference_id>.arm` into the signed payload — codex P2).
    items[it.id] =
      it.arm !== undefined && !BATTERY_PREFERENCE_ITEM_IDS.has(it.id)
        ? { arm: it.arm, outcome: it.outcome }
        : { outcome: it.outcome };
  }
  const payload: Record<string, unknown> = {
    persona: { ...input.persona },
    items,
  };
  if (input.reason !== undefined) payload.reason = input.reason;
  return payload;
}

/** The default battery items (the template's curated trust root) — re-exported so
 * the runner + fixtures share the one canonical list. */
export const DEFAULT_BATTERY_ITEMS = COUNTER_INTUITION_BATTERY_ITEMS_V1;

/**
 * Build the default, template-valid `BatteryStudySpec` over the curated 6-item
 * battery. A pure builder: per-item 2-arm 50/50 (control vs treatment), block size
 * 2, the registered persona + behavior schema ids. This is the fixture the runtime
 * renders from until the DB-backed studio launch (PR C) lands.
 */
export function buildDefaultBatterySpec(): BatteryStudySpec {
  return {
    templateId: "counter_intuition_battery.v2",
    items: COUNTER_INTUITION_BATTERY_ITEMS_V1.map((i) => ({ ...i })),
    personaSchema: "counter_intuition_battery.persona.v1",
    // v2 behavior export schema (the v1 schema is frozen for legacy rows — codex P1).
    behaviorSchema: "counter_intuition_battery.v2",
    randomization: { blockSize: 2, allocation: [0.5, 0.5] },
    power: { mde: 0.1, n: 2400, alpha: 0.05 },
    comprehensionRequired: true,
  };
}
