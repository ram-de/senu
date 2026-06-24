/**
 * Study Studio — the `GameTemplate` registry (epic #87, build 1/5). A template is
 * a REUSABLE game mechanic plus the measurable outcome it produces: the metric it
 * reports, the behavior + persona schemas its completions are projected through,
 * and its capability envelope (how many arms it supports, what it can measure).
 * A `StudySpec` (`studySpec.ts`) instantiates a template into a concrete
 * experiment.
 *
 * This mirrors the code-based registry style of `exportEnvelope.ts`'s
 * `getBehaviorSchema`: a frozen default registry keyed by template id, with a
 * `getGameTemplate(id)` lookup that returns `undefined` on a miss (the caller
 * decides whether a miss is fatal). No DB — Phase 1 templates are declared in
 * code, exactly like the behavior schemas they reference.
 */

import type { ArmRole } from "./studySpec.js";

/** The single quantitative metric a template's primary outcome rolls up to. */
export type TemplateMetric =
  | "conversion"
  | "ctr"
  | "retention"
  | "session_persistence";

/** What a template can do — the design envelope a `StudySpec` must fit inside. */
export interface TemplateCapabilities {
  /** The maximum number of arms this template's mechanic supports. */
  maxArms: number;
  /**
   * The EXACT allowed arms (role-named, §11) the template's runner + export schema
   * understand, e.g. `[{ name: "calm", role: "baseline" }, { name: "urgent", role:
   * "manipulation" }]`. This carries the canonical name↔role BINDING, not just the
   * name set: `calm` IS the baseline, `urgent` IS the manipulation. The spec
   * validator rejects (codex P2)
   *   - an arm whose NAME is off-list (would be DROPPED at export — `sanitizeBehavior`
   *     only emits allow-listed arm values, silently losing the assignment);
   *   - an arm whose role doesn't MATCH the template's binding for that name (a
   *     swapped `{ name: "calm", role: "manipulation" }` would invert the
   *     preregistered contrast while exporting an apparently valid label);
   *   - a duplicate arm name (indistinguishable in the export).
   */
  arms: { name: string; role: ArmRole }[];
  /**
   * The EXPORTABLE PRIMARY-OUTCOME field names this template can emit — the only
   * fields a `StudySpec.primaryOutcome` may name. These are TRIAL outcomes
   * (post-manipulation), NOT pre-trial covariates: a covariate measured before
   * the A/B trial must never be preregistered as the primary outcome (codex P2).
   */
  measures: string[];
  /**
   * The PRE-TRIAL COVARIATE field names (persona items collected BEFORE the A/B
   * trial). They ride the export for stratification/heterogeneity analysis but
   * are NOT valid primary outcomes. Kept separate from `measures` so the spec
   * validator can reject a covariate-as-primary-outcome (codex P2).
   */
  covariates: string[];
}

/** A reusable game template: a mechanic + its measurable outcome + its schemas. */
export interface GameTemplate {
  /** The template id, e.g. "guess_the_price.v1" — the `StudySpec.templateId`. */
  id: string;
  /** Human-readable name for the studio UI. */
  name: string;
  /** The metric this template's primary outcome rolls up to. */
  metric: TemplateMetric;
  /** The registered behavior-export-schema id (see `exportEnvelope.ts`). */
  behaviorSchemaId: string;
  /** The registered persona-schema id collected before the A/B trial. */
  personaSchemaId: string;
  capabilities: TemplateCapabilities;
}

// ---------------------------------------------------------------------------
// Registry — code-based for Phase 1, keyed by template id (parallels behavior schemas)
// ---------------------------------------------------------------------------

/**
 * `GUESS_THE_PRICE_TEMPLATE_V1` (id `guess_the_price.v1`) — the first Study
 * Studio template. (Named distinctly from the same-id behavior schema
 * `GUESS_THE_PRICE_V1` in `exportEnvelope.ts` so the barrel re-export of both is
 * unambiguous; they share the schema id, not the symbol.)
 *
 * MECHANIC: the participant first answers a short PERSONA block (price
 * sensitivity, category familiarity, and whether they tend to over- or under-bid)
 * collected BEFORE the A/B trial, so the persona is measured independent of the
 * manipulation. Then a single price-guess trial runs under one of two arms:
 *   - `calm`   (baseline)     — no price anchor is shown;
 *   - `urgent` (manipulation) — a price anchor is shown before the guess.
 * The PRIMARY OUTCOME is `bought` (binary): did the participant buy at the shown
 * price? The metric is `conversion`. The persona profile + the `bought` outcome +
 * the assigned `arm` are what the export carries (see `GUESS_THE_PRICE_V1`
 * behavior schema in `exportEnvelope.ts`).
 */
export const GUESS_THE_PRICE_TEMPLATE_V1: GameTemplate = {
  id: "guess_the_price.v1",
  name: "Guess the Price",
  metric: "conversion",
  behaviorSchemaId: "guess_the_price.v1",
  personaSchemaId: "guess_the_price.persona.v1",
  capabilities: {
    // Two-arm A/B: calm (no anchor) vs urgent (anchor shown).
    maxArms: 2,
    // The exact role-named arms (§11): calm IS baseline, urgent IS manipulation.
    arms: [
      { name: "calm", role: "baseline" },
      { name: "urgent", role: "manipulation" },
    ],
    // The TRIAL outcome — the only valid primary outcome (binary `bought`).
    measures: ["bought"],
    // Pre-trial persona covariates (collected BEFORE the A/B trial) — exported
    // for stratification, never a primary outcome.
    covariates: ["priceSensitivity", "categoryFamiliarity", "bidDirection"],
  },
};

const DEFAULT_REGISTRY: ReadonlyMap<string, GameTemplate> = new Map([
  [GUESS_THE_PRICE_TEMPLATE_V1.id, GUESS_THE_PRICE_TEMPLATE_V1],
]);

/** Look up a registered game template by id. Returns undefined if unknown —
 * parallels `getBehaviorSchema`; the caller decides whether a miss is fatal. */
export function getGameTemplate(
  id: string,
  registry: ReadonlyMap<string, GameTemplate> = DEFAULT_REGISTRY,
): GameTemplate | undefined {
  return registry.get(id);
}
