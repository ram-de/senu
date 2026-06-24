/**
 * Study Studio — the CONFIGURABLE GAME RUNTIME (epic #87, build 3/5). The pure,
 * IO-free half of the spec-driven phone game: it turns a validated `StudySpec`
 * (`studySpec.ts`) instantiating the `GUESS_THE_PRICE_TEMPLATE_V1` template
 * (`templates.ts`) into the concrete things the runner needs —
 *
 *   1. the PRE-TRIAL persona items + comprehension item the participant answers
 *      BEFORE the manipulation (the contamination firewall, §11 / build #7),
 *   2. the SERVER-SIDE arm assignment (`assignArm`) — deterministic given a seed,
 *      NEVER chosen client-side (the §7.3 / startTask discipline), and
 *   3. the completion BEHAVIOR PAYLOAD (`buildGuessThePricePayload`) + the full
 *      canonical COMPLETION BODY (`buildCompletionBody`) the existing S2S HMAC
 *      webhook (`verifyCompletion`) verifies and pays on.
 *
 * It mirrors the package's pure-logic discipline: untrusted shapes in, a typed
 * value out, no DB / no network. The HMAC SIGNING itself lives at the server edge
 * (the PWA submit route signs with the study secret); this module only builds the
 * exact bytes that get signed, so the canonical payload matches `verifyCompletion`
 * and the behavior payload matches the `GUESS_THE_PRICE_V1` export schema
 * (`exportEnvelope.ts`) source paths (`persona.*`, `bought`, `arm`) field-for-field.
 */

import { createHash } from "node:crypto";
import type { StudySpec, StudyArm } from "./studySpec.js";
import { GUESS_THE_PRICE_TEMPLATE_V1, type GameTemplate } from "./templates.js";

// ---------------------------------------------------------------------------
// Persona + comprehension items — the PRE-TRIAL block (firewall before the arm)
// ---------------------------------------------------------------------------

/**
 * One persona covariate item the participant answers BEFORE the A/B trial. The
 * `id` is the payload key (so the export schema's `persona.<id>` source path
 * resolves), and `options` are the EXACT allow-listed values the
 * `GUESS_THE_PRICE_V1` behavior schema accepts — a value outside `options` would
 * be dropped at export (`sanitizeBehavior`), so the runtime only ever offers these.
 */
export interface PersonaItem {
  /** The payload key under `persona.<id>` (matches the export schema source). */
  id: string;
  /** The participant-facing prompt. */
  prompt: string;
  /** The allow-listed answer values + their participant-facing labels. */
  options: { value: string; label: string }[];
}

/**
 * The Guess-the-Price persona block — collected BEFORE the manipulation so the
 * covariates are measured independent of the arm (§11 firewall). The ids +
 * option values are EXACTLY the `GUESS_THE_PRICE_V1` covariate allow-lists
 * (`exportEnvelope.ts`): `price_sensitivity`, `category_familiarity`,
 * `bid_direction`. A change here MUST stay in lockstep with that schema or the
 * value is silently dropped at export.
 */
export const GUESS_THE_PRICE_PERSONA_ITEMS: readonly PersonaItem[] = [
  {
    id: "price_sensitivity",
    prompt: "When you shop, how much does the price drive your choice?",
    options: [
      { value: "low", label: "Barely — I buy what I like" },
      { value: "medium", label: "Somewhat — I weigh it" },
      { value: "high", label: "A lot — price decides" },
    ],
  },
  {
    id: "category_familiarity",
    prompt: "How familiar are you with everyday product prices?",
    options: [
      { value: "unfamiliar", label: "Not really" },
      { value: "somewhat", label: "A little" },
      { value: "familiar", label: "Very familiar" },
    ],
  },
  {
    id: "bid_direction",
    prompt: "When you guess a price, you usually guess…",
    options: [
      { value: "under", label: "Below the real price" },
      { value: "accurate", label: "About right" },
      { value: "over", label: "Above the real price" },
    ],
  },
] as const;

/** The set of valid values per persona item id (for server-side validation). */
export const GUESS_THE_PRICE_PERSONA_ALLOW: Readonly<
  Record<string, readonly string[]>
> = Object.freeze(
  Object.fromEntries(
    GUESS_THE_PRICE_PERSONA_ITEMS.map((item) => [
      item.id,
      item.options.map((o) => o.value),
    ]),
  ),
);

/** The comprehension check shown BEFORE the trial (the build #7 gate). A single
 * unambiguous question with one correct option; `correctValue` is graded
 * server-side and the result rides the completion as the `attention` flag. */
export interface ComprehensionItem {
  prompt: string;
  options: { value: string; label: string }[];
  correctValue: string;
}

export const GUESS_THE_PRICE_COMPREHENSION: ComprehensionItem = {
  prompt: "In this task, what are you deciding?",
  options: [
    { value: "buy", label: "Whether to buy the product at the shown price" },
    { value: "rate", label: "How much you like the product's design" },
    { value: "share", label: "Whether to share the product with a friend" },
  ],
  correctValue: "buy",
};

// ---------------------------------------------------------------------------
// Server-side, deterministic arm assignment (NEVER client-chosen — §7.3)
// ---------------------------------------------------------------------------

/**
 * Deterministically assign a participant to an arm from the spec's allocation
 * weights, using `seed` as the only entropy. SERVER-SIDE ONLY (the caller passes
 * a server-known seed — the attempt token — so the browser can never influence
 * the assignment, mirroring `startTask`'s "Senu assigns, never the client" rule).
 *
 * Method: hash the seed to a uniform u ∈ [0, 1), then pick the arm whose
 * cumulative allocation interval contains u. The spec's `allocation` is
 * index-aligned to `arms` and sums to 1 (enforced by `parseStudySpec`), so the
 * intervals tile [0, 1) exactly and every arm with positive weight is reachable.
 *
 * DETERMINISM: the same `(spec, seed)` always yields the same arm — so the arm
 * the runner shows the participant and the arm the completion is signed under are
 * one value, computed once on the server, never re-rolled.
 */
/**
 * Compute the arm-assignment SEED for an attempt (#121 — sticky arm).
 *
 * THE VALIDITY INVARIANT: when a study allows REPEAT participants, the assigned arm
 * MUST be a deterministic function of the PARTICIPANT IDENTITY (+ study), NOT the
 * per-attempt token — otherwise the same person re-playing could be re-randomized
 * into the OTHER arm and appear in both arms of a between-subject A/B (within-subject
 * contamination). This helper centralizes that decision so the page render and the
 * submit re-derivation can never disagree:
 *
 *   - `allowRepeat === false` (the default — every existing study): the seed is the
 *     per-attempt `token`, EXACTLY as before. Single-attempt behaviour and every
 *     existing randomization/blinding test are byte-identical (a study with repeats
 *     off never has two attempts per participant anyway, so token-seeding and
 *     participant-seeding would agree — but we keep the token to guarantee no drift).
 *   - `allowRepeat === true`: the seed is a stable, server-known
 *     `repeat:<studyId>:<participantId>` string. Every attempt by the same
 *     participant on the same study hashes to the SAME arm. The seed never crosses to
 *     the client (blinding intact — only the trial PRESENTATION does), and the raw
 *     participant id is hashed by `assignArm`'s SHA-256, not exposed.
 *
 * The seed is domain-prefixed (`repeat:`) so it can never collide with a real attempt
 * token's value space.
 */
export function armSeed(input: {
  token: string;
  participantId: string;
  studyId: string;
  allowRepeat: boolean;
}): string {
  if (!input.allowRepeat) return input.token;
  return `repeat:${input.studyId}:${input.participantId}`;
}

export function assignArm(spec: StudySpec, seed: string): StudyArm {
  const allocation = spec.randomization.allocation;
  const arms = spec.arms;
  if (arms.length === 0) {
    throw new Error("assignArm: spec has no arms");
  }
  // Length is guaranteed equal by parseStudySpec; guard defensively anyway so a
  // hand-built spec can never index past the allocation array.
  if (allocation.length !== arms.length) {
    throw new Error(
      `assignArm: allocation length (${allocation.length}) != arm count (${arms.length})`,
    );
  }

  const u = seedToUnitInterval(seed);
  let cumulative = 0;
  for (let i = 0; i < arms.length; i++) {
    cumulative += allocation[i] ?? 0;
    if (u < cumulative) return arms[i]!;
  }
  // Floating-point: u could be a hair below 1 while the cumulative sum lands a
  // hair below 1 too. Fall back to the last positively-weighted arm.
  return arms[arms.length - 1]!;
}

/** Hash `seed` (SHA-256) into a uniform double in [0, 1). Takes the top 52 bits
 * of the digest so the value spans the full mantissa without bias. */
function seedToUnitInterval(seed: string): number {
  const digest = createHash("sha256").update(seed).digest();
  // Read 7 bytes (56 bits) and keep the high 52 (the double mantissa width).
  let acc = 0;
  for (let i = 0; i < 7; i++) {
    acc = acc * 256 + digest[i]!;
  }
  // acc ∈ [0, 2^56). Scale to [0, 1): divide by 2^56.
  return acc / 2 ** 56;
}

// ---------------------------------------------------------------------------
// Completion payload — the bytes the S2S HMAC webhook verifies + pays on
// ---------------------------------------------------------------------------

/** A validated persona profile (covariate values) collected pre-trial. */
export type GuessThePricePersona = Record<string, string>;

/**
 * Build the Guess-the-Price BEHAVIOR PAYLOAD — the jsonb the completion carries,
 * projected at export through `GUESS_THE_PRICE_V1` (`exportEnvelope.ts`). The
 * shape MUST match that schema's source paths exactly:
 *   - `persona.<id>` for each covariate (string allow-listed),
 *   - `bought` (boolean — the primary outcome / conversion),
 *   - `arm` (string — the server-assigned arm name, allow-listed `calm`/`urgent`),
 *   - `reason` (optional free text — EXCLUDED at export, recorded as a redaction).
 *
 * `arm` is carried VERBATIM so the export reflects the actual assignment; "which
 * arm is control" is declared Sidira-side, never inferred here (payout firewall).
 */
export function buildGuessThePricePayload(input: {
  arm: string;
  persona: GuessThePricePersona;
  /** The primary outcome: did the participant buy at the shown price? (conversion). */
  bought: boolean;
  /** Optional free-text reason — excluded at export by default (A7 §6). */
  reason?: string;
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    persona: { ...input.persona },
    bought: input.bought,
    arm: input.arm,
  };
  if (input.reason !== undefined) payload.reason = input.reason;
  return payload;
}

/**
 * The completion body the S2S webhook verifies, mirroring
 * `completionBodySchema` (`verifyCompletion.ts`) field-for-field. This builds the
 * value that gets HMAC-SIGNED at the server edge — it does NOT sign (the secret
 * lives only at the route). `payload_checksum` is the SHA-256 of the canonical
 * payload, computed here so the body is self-consistent (verify recomputes it).
 *
 * The buy/keep choice NEVER changes payout: this body carries `arm` + persona +
 * `bought` for the data export only; the payout is the study's flat price,
 * decided by `verifyCompletion` → `applyCompletion`, independent of `bought`.
 */
export function buildCompletionBody(input: {
  attemptId: string;
  token: string;
  arm: string;
  payload: unknown;
  payloadChecksum: string;
  attention: boolean;
  durationS: number;
  nonce: string;
  deviceFingerprint?: string | null;
}): {
  attempt_id: string;
  token: string;
  arm: string;
  attention: boolean;
  duration_s: number;
  payload_checksum: string;
  payload: unknown;
  nonce: string;
  device_fingerprint?: string | null;
} {
  const body = {
    attempt_id: input.attemptId,
    token: input.token,
    arm: input.arm,
    attention: input.attention,
    duration_s: input.durationS,
    payload_checksum: input.payloadChecksum,
    payload: input.payload,
    nonce: input.nonce,
  };
  if (input.deviceFingerprint !== undefined) {
    return { ...body, device_fingerprint: input.deviceFingerprint };
  }
  return body;
}

// ---------------------------------------------------------------------------
// Spec → runner view-model (what the client renders; no arm leaks here)
// ---------------------------------------------------------------------------

/**
 * The arm-specific trial parameters the runner reads. For Guess the Price the
 * only knob is whether a price ANCHOR is shown before the guess (`urgent` =
 * manipulation shows it; `calm` = baseline does not). Derived from the arm's
 * `params` with a safe default so a sparsely-authored spec still renders.
 */
export interface TrialParams {
  /** Show a price anchor before the buy decision? (the manipulation). */
  anchorShown: boolean;
  /** The anchor price label to show when `anchorShown` (display only). */
  anchorLabel: string | null;
}

/** Read the trial params out of an assigned arm's `params`, defaulting by role:
 * a `manipulation` arm shows the anchor, a `baseline` arm does not — unless the
 * spec explicitly overrides `anchorShown`. */
export function trialParamsForArm(arm: StudyArm): TrialParams {
  const raw = arm.params ?? {};
  const explicit = raw.anchorShown;
  const anchorShown =
    typeof explicit === "boolean" ? explicit : arm.role === "manipulation";
  const labelRaw = raw.anchorLabel;
  const anchorLabel = typeof labelRaw === "string" ? labelRaw : null;
  return { anchorShown, anchorLabel };
}

// ---------------------------------------------------------------------------
// Default fixture spec — exercises the runtime end-to-end WITHOUT a DB.
//
// PR 5/5 wires the real `study_specs` table + per-study launch; until then the
// runtime is driven by this default builder over `GUESS_THE_PRICE_TEMPLATE_V1`,
// so the whole flow (persona → server-assigned arm → trial → completion) runs
// against a real, template-valid `StudySpec`. It is intentionally a 50/50 calm vs
// urgent A/B at a small block size, the canonical Guess-the-Price design.
// ---------------------------------------------------------------------------

/** The product shown in the default fixture's trial (display only). */
export interface GuessThePriceProduct {
  name: string;
  /** The price the participant decides to buy-or-not at (rupee label). */
  priceLabel: string;
  /** The anchor shown to the `urgent` (manipulation) arm only. */
  anchorLabel: string;
}

export const DEFAULT_GUESS_THE_PRICE_PRODUCT: GuessThePriceProduct = {
  name: "Wireless earbuds",
  priceLabel: "₹1,499",
  anchorLabel: "₹2,999",
};

/**
 * Build the default, template-valid Guess-the-Price `StudySpec`. A pure builder
 * over `GUESS_THE_PRICE_TEMPLATE_V1`: a 2-arm 50/50 A/B (`calm` baseline = no
 * anchor, `urgent` manipulation = anchor shown), block size 2, primary outcome
 * `bought`. This is the fixture the runtime renders from until the DB lands.
 */
export function buildDefaultGuessThePriceSpec(
  template: GameTemplate = GUESS_THE_PRICE_TEMPLATE_V1,
  product: GuessThePriceProduct = DEFAULT_GUESS_THE_PRICE_PRODUCT,
): StudySpec {
  return {
    templateId: template.id,
    arms: [
      {
        name: "calm",
        role: "baseline",
        params: { anchorShown: false, anchorLabel: null },
      },
      {
        name: "urgent",
        role: "manipulation",
        params: { anchorShown: true, anchorLabel: product.anchorLabel },
      },
    ],
    personaSchema: template.personaSchemaId,
    behaviorSchema: template.behaviorSchemaId,
    randomization: { blockSize: 2, allocation: [0.5, 0.5] },
    power: { mde: 0.1, n: 400, alpha: 0.05 },
    primaryOutcome: "bought",
  };
}
