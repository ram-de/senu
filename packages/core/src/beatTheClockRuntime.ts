/**
 * Beat the Clock — the CONFIGURABLE GAME RUNTIME (epic #112; sidira#484). The pure,
 * IO-free half of the spec-driven timed-deal game: it turns a validated
 * `BeatTheClockSpec` (`beatTheClock.ts`) instantiating the
 * `BEAT_THE_CLOCK_TEMPLATE_V1` template (`templates.ts`) into the concrete things
 * the runner needs —
 *
 *   1. the PRE-SESSION persona items + comprehension item the participant answers
 *      BEFORE the timed session (the contamination firewall, §11) — so the
 *      covariates are measured INDEPENDENT of the arm,
 *   2. the SERVER-SIDE arm assignment (`assignBeatTheClockArm`) — deterministic
 *      given a seed (the attempt token), NEVER chosen client-side (§7.3 / the
 *      `startTask` discipline), and
 *   3. the SESSION VIEW the client renders (`beatTheClockSessionView`) — the deal
 *      feed in the arm's PRESENTATION (sort order, badge, savings framing, decoy)
 *      with the timer style — but NEVER the arm's name/role, so the participant
 *      can't infer the manipulation.
 *
 * THE A/B LAYER ONLY CHANGES PRESENTATION, NEVER THE PAYOUT (the firewall, §9). An
 * arm may re-sort the feed, badge a deal, reframe a value, restyle the timer, or
 * inject a dominated decoy — but the deal SET and every deal's `valuePaise` /
 * `timeCostS` are arm-INVARIANT (this module preserves the pool's values verbatim;
 * the only thing the lever touches is ORDER + decoration + an injected decoy whose
 * own value/time are copied from its target, never minted). The decoy is a
 * presentation-only sibling: it is never the trust root for payout.
 *
 * SCOPE (#112): this is the RUNTIME (persona/comprehension + arm assignment + the
 * client view + a MINIMAL flat behavior payload) only. The CHOICE-LINKED payout
 * computation is #113 and the behavior/persona EXPORT schema is #114 — both are
 * deliberately absent here. The payload this module builds carries only what the
 * EXISTING flat completion path already accepts (persona + arm + a single binary
 * `converted` outcome); the rich per-deal behavior (which deals claimed, order,
 * timing) is captured CLIENT-SIDE in the runner's state for #113/#114, NOT added to
 * the signed completion payload (whose shape stays unchanged this ticket).
 *
 * It mirrors `gameRuntime.ts` / `batteryRuntime.ts`: untrusted shapes resolved into
 * a typed value, no DB, no network. HMAC SIGNING lives at the server edge (the PWA
 * submit route signs with the study secret); this module only builds the bytes.
 */

import { createHash } from "node:crypto";
import type {
  BeatTheClockSpec,
  BtcArm,
  BtcDeal,
  BtcLever,
  BtcLocalizedText,
} from "./beatTheClock.js";
import type { BeatTheClockPayoutResult } from "./beatTheClockPayout.js";
import {
  effectiveLever,
  BTC_DEFAULT_SESSION_DURATION_S,
  BTC_DEFAULT_MIN_PAISE,
  BTC_DEFAULT_MAX_PAISE,
} from "./beatTheClock.js";
import { BTC_EARNED_ABOVE_BAR_PAISE } from "./templates.js";

// ---------------------------------------------------------------------------
// Persona + comprehension items — the PRE-SESSION block (firewall before the arm)
// ---------------------------------------------------------------------------

/** One persona covariate item answered BEFORE the timed session. `id` is the
 * payload key (`persona.<id>`); `options` are the allow-listed values. Mirrors
 * `PersonaItem` in `gameRuntime.ts` (re-declared so Beat the Clock does not couple
 * to the Guess-the-Price runtime module). */
export interface BtcPersonaItem {
  /** The payload key under `persona.<id>`. */
  id: string;
  /** The participant-facing prompt. */
  prompt: string;
  /** The allow-listed answer values + their participant-facing labels. */
  options: { value: string; label: string }[];
}

/**
 * The Beat-the-Clock persona block — collected BEFORE the manipulation so the
 * covariates are measured independent of the arm (§11 firewall). The ids match the
 * template's `capabilities.covariates` (`budgetPressure`, `shoppingStyle`,
 * `riskAppetite`). The EXPORT schema is #114; until then the runtime simply offers
 * these ids + the server validates submitted values against the allow-lists below.
 */
export const BEAT_THE_CLOCK_PERSONA_ITEMS: readonly BtcPersonaItem[] = [
  {
    id: "budgetPressure",
    prompt: "How tight is your monthly budget?",
    options: [
      { value: "tight", label: "Pretty tight — every rupee counts" },
      { value: "ok", label: "Comfortable enough" },
      { value: "relaxed", label: "I don't really track it" },
    ],
  },
  {
    id: "shoppingStyle",
    prompt: "When you see deals, you usually…",
    options: [
      { value: "fast", label: "Grab fast before they're gone" },
      { value: "compare", label: "Compare carefully, then pick" },
    ],
  },
  {
    id: "riskAppetite",
    prompt: "A slow-but-bigger deal vs a quick-but-smaller one — you lean…",
    options: [
      { value: "safe", label: "Quick and sure" },
      { value: "balanced", label: "Depends on the gap" },
      { value: "bold", label: "Go for the big one" },
    ],
  },
] as const;

/** The set of valid values per persona item id (for server-side validation). */
export const BEAT_THE_CLOCK_PERSONA_ALLOW: Readonly<
  Record<string, readonly string[]>
> = Object.freeze(
  Object.fromEntries(
    BEAT_THE_CLOCK_PERSONA_ITEMS.map((item) => [
      item.id,
      item.options.map((o) => o.value),
    ]),
  ),
);

/** The comprehension check shown BEFORE the session (the attention gate). A single
 * unambiguous question; `correctValue` is graded SERVER-SIDE and rides the
 * completion as the `attention` flag. Mirrors `ComprehensionItem`. */
export interface BtcComprehensionItem {
  prompt: string;
  options: { value: string; label: string }[];
  correctValue: string;
}

export const BEAT_THE_CLOCK_COMPREHENSION: BtcComprehensionItem = {
  prompt: "In this game, what is the catch?",
  options: [
    {
      value: "time",
      label: "Each deal costs time, and there isn't time for them all",
    },
    { value: "free", label: "Everything is free and unlimited" },
    { value: "quiz", label: "You answer a quiz at the end" },
  ],
  correctValue: "time",
};

// ---------------------------------------------------------------------------
// Server-side, deterministic arm assignment (NEVER client-chosen — §7.3)
// ---------------------------------------------------------------------------

/**
 * Deterministically assign a participant to a Beat-the-Clock arm from the spec's
 * allocation weights, using `seed` (the attempt token) as the only entropy.
 * SERVER-SIDE ONLY: the caller passes a server-known seed, so the browser can never
 * influence the assignment. Same hash → cumulative-interval method as
 * `gameRuntime.ts`'s `assignArm`, so the two paths randomize identically; reproduced
 * here because a `BtcArm` is not a `StudyArm` (different params shape).
 *
 * DETERMINISM: the same `(spec, seed)` always yields the same arm — the arm the
 * runner renders the participant and the arm the completion is signed under are one
 * value, computed once on the server, never re-rolled.
 */
export function assignBeatTheClockArm(
  spec: BeatTheClockSpec,
  seed: string,
): BtcArm {
  const arms = spec.arms;
  const allocation = spec.randomization.allocation;
  if (arms.length === 0) {
    throw new Error("assignBeatTheClockArm: spec has no arms");
  }
  // Length is guaranteed equal by parseBeatTheClockSpec; guard defensively.
  if (allocation.length !== arms.length) {
    throw new Error(
      `assignBeatTheClockArm: allocation length (${allocation.length}) != arm count (${arms.length})`,
    );
  }
  const u = seedToUnitInterval(seed);
  let cumulative = 0;
  for (let i = 0; i < arms.length; i++) {
    cumulative += allocation[i] ?? 0;
    if (u < cumulative) return arms[i]!;
  }
  return arms[arms.length - 1]!;
}

/** Hash `seed` (SHA-256) into a uniform double in [0, 1). Top 52 bits of the
 * digest — identical to `gameRuntime.ts` / `batteryRuntime.ts`. */
function seedToUnitInterval(seed: string): number {
  const digest = createHash("sha256").update(seed).digest();
  let acc = 0;
  for (let i = 0; i < 7; i++) {
    acc = acc * 256 + digest[i]!;
  }
  return acc / 2 ** 56;
}

// ---------------------------------------------------------------------------
// Spec → session view-model (what the client renders; no arm name leaks here)
// ---------------------------------------------------------------------------

/** A localized string resolved to a display string for `lang` (default `en`, the
 * AUTHORITATIVE fallback; the `ta` DRAFT falls back to `en` when absent). */
function localized(text: BtcLocalizedText, lang: "en" | "ta"): string {
  if (lang === "ta" && text.ta) return text.ta;
  return text.en;
}

/** A `decoy:` suffix on an injected decoy's id, so it is distinguishable from the
 * real pool deal it shadows (the runtime/export never treats it as a pool deal). */
export const BTC_DECOY_ID_PREFIX = "decoy:";

/** One deal as the client renders it: the pool's arm-INVARIANT value + time, plus
 * the arm's PRESENTATION decoration (badge, savings pill, "is this the decoy"). The
 * arm name is NOT here. `valuePaise` / `timeCostS` are copied VERBATIM from the
 * pool (or, for the decoy, from its target) — the lever never alters them. */
export interface BtcDealView {
  /** Stable id (a real pool id, or `decoy:<targetId>` for an injected decoy). */
  id: string;
  /** Display name resolved to the chosen locale. */
  name: string;
  emoji: string;
  /** The arm-invariant ₹ value, in paise (verbatim from the pool / decoy target). */
  valuePaise: number;
  /** The arm-invariant claim time cost, in seconds (verbatim). */
  timeCostS: number;
  /** The E1 urgency badge label, when this deal is the badged one (else null). */
  badge: string | null;
  /** The E2 savings-framing pill text, when savings framing is on (else null). */
  savingsLabel: string | null;
  /** True iff this is the injected decoy (H3) — presentation only, never payout. */
  isDecoy: boolean;
  /** True iff this is the decoy's TARGET deal (so the runner can highlight it). */
  isDecoyTarget: boolean;
  /**
   * Is this card CLAIMABLE? Every REAL pool deal is `true`; the injected decoy is
   * `false` — it is a presentation-only sibling that exerts the attraction effect on
   * the target's appeal but can NEVER be claimed or banked. This is what keeps the
   * arm's ACTIONABLE deal set arm-INVARIANT: a `treatment` participant can claim the
   * exact same set of real deals (same values/times) a `control` participant can —
   * only the surrounding presentation (incl. the un-claimable decoy) differs.
   */
  claimable: boolean;
}

/** The full session view the route hands the client: the deal feed in the arm's
 * presentation order, the timer style, the session clock + the (display-only)
 * payout bounds. NO arm name/role crosses here — only the presentation. */
export interface BeatTheClockSessionView {
  /** The deal feed, sorted + decorated per the arm's lever (values untouched). */
  deals: BtcDealView[];
  /** The countdown timer style: `calm` (neutral) or `loud` (H2 manipulation). */
  timerStyle: BtcLever["timerStyle"];
  /** The session duration in seconds (the shared clock all claims draw down). */
  sessionDurationS: number;
  /** Display-only guaranteed floor / cap, in paise (the realized payout is
   * computed SERVER-SIDE in #113 and is arm-invariant; shown so the runner can
   * surface "earned so far" and the floor). */
  payoutFloorPaise: number;
  payoutCapPaise: number;
}

/**
 * Resolve a deal pool to the arm's PRESENTATION feed. PURE: it copies each deal's
 * value + time VERBATIM (arm-invariant — the firewall) and only changes ORDER and
 * DECORATION:
 *   - `sortMode`: `value` sorts by ₹ descending; `efficiency` by ₹-per-second (H1).
 *   - `urgencyBadge` (E1): tags the named deal with the badge label and floats it to
 *     the top (after the sort).
 *   - `savingsFraming` (E2): adds a "Save ₹X" pill to every card (display only — the
 *     pill text is derived, never a new payout).
 *   - `decoy` (H3): injects a dominated sibling of the target deal — SAME value, a
 *     longer time — right after the target. The decoy carries the TARGET's value
 *     verbatim and a derived (longer) time; it is flagged `isDecoy` and excluded
 *     from any payout trust root (#113 computes payout from the POOL, not the view).
 *
 * The lever is NORMALIZED via `effectiveLever` so a no-op optional (e.g.
 * `savingsFraming: false`, a disabled decoy) renders identically to the neutral
 * baseline — the presentation can't silently diverge from the spec's intent.
 */
export function resolveBeatTheClockDeals(
  pool: readonly BtcDeal[],
  lever: BtcLever,
  lang: "en" | "ta" = "en",
): BtcDealView[] {
  const eff = effectiveLever(lever);

  // 1. Base order: a stable copy, then the sort the arm asks for.
  const sorted = pool.slice();
  if (eff.sortMode === "efficiency") {
    // ₹-per-second descending; ties broken by value desc, then id for stability.
    sorted.sort(
      (a, b) =>
        b.valuePaise / b.timeCostS - a.valuePaise / a.timeCostS ||
        b.valuePaise - a.valuePaise ||
        a.id.localeCompare(b.id),
    );
  } else {
    // value descending; ties broken by id for stability.
    sorted.sort(
      (a, b) => b.valuePaise - a.valuePaise || a.id.localeCompare(b.id),
    );
  }

  // 2. Map to view rows, applying badge + savings decoration. Values are VERBATIM.
  const badgeId = eff.urgencyBadge?.dealId;
  const badgeLabel = eff.urgencyBadge
    ? localized(eff.urgencyBadge.label, lang)
    : null;
  const decoyTargetId = eff.decoy?.targetDealId;

  let rows: BtcDealView[] = sorted.map((d) => ({
    id: d.id,
    name: localized(d.name, lang),
    emoji: d.emoji,
    valuePaise: d.valuePaise, // arm-invariant — verbatim from the pool
    timeCostS: d.timeCostS, // arm-invariant — verbatim from the pool
    badge: badgeId === d.id ? badgeLabel : null,
    savingsLabel: eff.savingsFraming ? savingsPillFor(d.valuePaise) : null,
    isDecoy: false,
    isDecoyTarget: decoyTargetId === d.id,
    claimable: true, // every REAL pool deal is claimable (arm-invariant set)
  }));

  // 3. E1: float the badged deal to the top (after the sort).
  if (badgeId !== undefined) {
    const i = rows.findIndex((r) => r.id === badgeId);
    if (i > 0) {
      const [badged] = rows.splice(i, 1);
      rows.unshift(badged!);
    }
  }

  // 4. H3: inject the dominated decoy right after its target. The decoy is a
  //    presentation-only sibling — SAME value as the target (verbatim), a longer
  //    time so it is dominated — and crucially NOT claimable (`claimable: false`).
  //    It exerts the attraction effect on the target's appeal but can never be
  //    claimed or banked, so the arm's ACTIONABLE deal set stays arm-invariant (the
  //    firewall). It is NEVER a payout trust root either (#113 reads the pool).
  if (decoyTargetId !== undefined) {
    const ti = rows.findIndex((r) => r.id === decoyTargetId);
    const target = ti >= 0 ? rows[ti] : undefined;
    if (target) {
      const decoyTimeCostS = Math.max(
        target.timeCostS + 1,
        Math.ceil(target.timeCostS * 1.4),
      );
      const decoyRow: BtcDealView = {
        id: `${BTC_DECOY_ID_PREFIX}${target.id}`,
        name: target.name,
        emoji: target.emoji,
        valuePaise: target.valuePaise, // SAME value — the dominated lookalike
        timeCostS: decoyTimeCostS, // longer ⇒ strictly dominated
        badge: null,
        savingsLabel: eff.savingsFraming
          ? savingsPillFor(target.valuePaise)
          : null,
        isDecoy: true,
        isDecoyTarget: false,
        claimable: false, // presentation-only — never claimed/banked
      };
      rows = [...rows.slice(0, ti + 1), decoyRow, ...rows.slice(ti + 1)];
    }
  }

  return rows;
}

/** The E2 "Save ₹X" pill text for a deal value (display only). Frames the value as
 * a saving (~1.6× the value, rounded to whole rupees) — a perceived-worth nudge
 * that NEVER changes the realized payout. Pure. */
function savingsPillFor(valuePaise: number): string {
  const rupees = Math.round((valuePaise / 100) * 1.6);
  return `Save ₹${rupees}`;
}

/** Build the blinded session view the route hands the client for a server-assigned
 * arm. Only the arm's PRESENTATION (the resolved feed + timer style) crosses; the
 * arm name/role never does. The submit re-derives the arm from the token to sign. */
export function beatTheClockSessionView(
  spec: BeatTheClockSpec,
  pool: readonly BtcDeal[],
  token: string,
  lang: "en" | "ta" = "en",
): BeatTheClockSessionView {
  const arm = assignBeatTheClockArm(spec, token);
  return {
    deals: resolveBeatTheClockDeals(pool, arm.lever, lang),
    timerStyle: effectiveLever(arm.lever).timerStyle,
    sessionDurationS: spec.sessionDurationS,
    payoutFloorPaise: spec.payoutBounds.minPaise,
    payoutCapPaise: spec.payoutBounds.maxPaise,
  };
}

// ---------------------------------------------------------------------------
// Completion payload — the bytes the S2S HMAC webhook verifies + pays on
//
// SCOPE #112: a MINIMAL flat payload (persona + arm + a single binary `converted`
// outcome) that the EXISTING completion path already accepts. The choice-linked
// payout (#113) and the rich behavior export envelope (#114) are deliberately
// absent — the rich per-deal behavior is captured CLIENT-SIDE in the runner state,
// not added here, so this ticket leaks NO money-path / payload-shape change.
// ---------------------------------------------------------------------------

/** A validated persona profile (covariate values) collected pre-session. */
export type BeatTheClockPersona = Record<string, string>;

/**
 * Build the Beat-the-Clock BEHAVIOR PAYLOAD — the canonical shape the completion
 * path carries. Mirrors `buildGuessThePricePayload`:
 *   - `persona.<id>` for each covariate (string allow-listed),
 *   - `converted` (boolean — the primary outcome / conversion),
 *   - `arm` (string — the server-assigned arm name, carried VERBATIM).
 *
 * CHOICE-LINKED PAYOUT (#113): the `claimedDealIds` the participant banked also ride
 * the payload when supplied, so they are HMAC-signed + checksum-bound (the server
 * RE-DERIVES ₹ from these ids against the spec — it never trusts a client amount;
 * see `beatTheClockPayout.ts`). Absent ⇒ the flat path (no choice-linked field).
 * The full per-deal trace (order, timing) stays client-side for the export envelope
 * (#114); only the banked ids — the payout's invariant input — are signed here.
 *
 * CHOICE AUDIT for export (#114): when the server's already-computed
 * `BeatTheClockPayoutResult` is supplied (`payout`), a READ-ONLY audit block rides the
 * signed payload — the counted/dropped deal ids, the raw vs clamped paise, the counted
 * time, the floor/cap clamp flags, and the session duration the payout was computed
 * against. This is the data the #114 behavior-export schema allowlists; it CHANGES
 * NOTHING about the realized ₹ (that is `payout.payoutPaise`, computed independently in
 * `beatTheClockPayout.ts` — this only records what was already produced). Omitted ⇒ no
 * audit block (back-compat with the flat / pre-#114 path).
 *
 * `arm` is verbatim so a later export reflects the actual assignment; "which arm is
 * control" is the role name (§11), never inferred. The payout is ARM-INVARIANT: the
 * arm rides the payload for the EXPORT/analysis, NEVER as an input to the ₹.
 */
export function buildBeatTheClockPayload(input: {
  arm: string;
  persona: BeatTheClockPersona;
  /** LEGACY binary (`claims.length > 0`) — the participant cleared the floor by
   * engaging. CEILINGED at ~100%; kept in the payload for back-compat but it is NO
   * LONGER the Experiment 2 primary. The PRIMARY (`earnedPaise`) + its sign-companion
   * (`earnedAboveBar`) are SERVER-DERIVED from `payout` below, NEVER from this client
   * boolean. */
  converted: boolean;
  /** The REAL, claimable deal ids the participant banked (choice-linked payout,
   * #113). Omitted on the flat path. The server re-derives ₹ from these + the spec;
   * it is NEVER an amount the client controls. */
  claimedDealIds?: readonly string[];
  /** The server's already-computed choice-linked payout RESULT + the session duration
   * it was computed against (#114 export audit). Read-only — recording it here NEVER
   * changes the realized ₹ (`computeBeatTheClockPayout` derived it independently).
   *
   * When supplied, the EXPERIMENT 2 PRIMARY outcomes are DERIVED here SERVER-SIDE from
   * `payout.payoutPaise` (the arm-invariant realized ₹): `earnedPaise` = that clamped
   * amount, and `earnedAboveBar` = `payoutPaise >= BTC_EARNED_ABOVE_BAR_PAISE`. Both
   * come from the trusted server payout, never the client — derived alongside the audit
   * so the export reads a server truth, not the ceilinged client `converted`. */
  payout?: BeatTheClockPayoutResult & { sessionDurationS: number };
  /** The SPEC's frozen `primaryOutcome` (provenance). The Experiment 2 continuous
   * primary (`earnedPaise`) + its sign-companion (`earnedAboveBar`) are emitted ONLY
   * when the spec's primary IS `earnedPaise` — so a row never carries an outcome field
   * the spec didn't pre-register on. A LEGACY `converted`-primary spec (Experiment 1)
   * therefore writes NO `earnedPaise`, and the export legacy fallback resolves it on
   * its declared `converted` (codex P2 — the exported primary tracks the frozen spec,
   * never the schema id alone). Absent ⇒ emit the continuous fields (the Experiment 2
   * default + back-compat for callers/tests that don't thread the spec). */
  primaryOutcome?: string;
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    persona: { ...input.persona },
    converted: input.converted,
    arm: input.arm,
  };
  // PROVENANCE STAMP (codex P2): record the spec's FROZEN primary on the row so the
  // export can tell a genuinely-legacy `converted`-primary row from a true Exp-2 row
  // that merely LOST its `earnedPaise` (flat/no-payout path, or a malformed row). The
  // export's legacy fallback fires ONLY on this stamp — never on field presence alone
  // (every BTC payload carries `converted`, so presence is ambiguous). A true Exp-2 row
  // missing `earnedPaise` stays continuous and reads `outcome: null`, never recast as a
  // legacy conversion. Stamped only when the caller threads a primary.
  if (input.primaryOutcome !== undefined) {
    payload.primaryOutcomeField = input.primaryOutcome;
  }
  // Emit the continuous Experiment 2 primary ONLY for a spec that pre-registered on it
  // (or when the caller doesn't thread a primary — the Exp-2 default). A `converted`-
  // primary spec writes no `earnedPaise`, so the export reflects its frozen outcome.
  const emitsContinuousPrimary =
    input.primaryOutcome === undefined || input.primaryOutcome === "earnedPaise";
  if (input.payout !== undefined && emitsContinuousPrimary) {
    // EXPERIMENT 2 PRIMARY (server-derived from the arm-invariant payout, NOT the
    // client `converted`): the continuous realized ₹ + the binary sign-companion.
    const earnedPaise = Number(input.payout.payoutPaise);
    payload.earnedPaise = earnedPaise;
    payload.earnedAboveBar = earnedPaise >= BTC_EARNED_ABOVE_BAR_PAISE;
  }
  if (input.claimedDealIds !== undefined) {
    // Carried in a stable order so the canonical checksum/signature is deterministic.
    payload.claimedDealIds = [...input.claimedDealIds].sort();
  }
  if (input.payout !== undefined) {
    // The READ-ONLY choice audit the #114 export allowlists. Explicit, primitive
    // fields ONLY (no spread of an unknown shape) so nothing un-permitted leaks; the
    // realized payout is recorded, never re-computed here.
    //
    // SECURITY (#114 codex HIGH): `countedDealIds` are PROVEN curated-pool members
    // (computeBeatTheClockPayout admits an id only if it resolves in the arm-invariant
    // pool), so they are safe pool-choice ids — carried sorted (deterministic checksum).
    // `droppedDealIds`, by contrast, contains UNTRUSTED, UNRESOLVED client strings
    // (unknown ids / decoys / dupes the participant POSTed verbatim) — a hostile client
    // could stuff a phone / VPA / customer id in there. We therefore carry ONLY the
    // COUNT of dropped claims (the analytic signal — "how many claims were rejected"),
    // NEVER the raw dropped strings, so no participant-controlled free string can ride
    // the export through this field.
    const p = input.payout;
    payload.payout = {
      countedDealIds: [...p.countedDealIds].sort(),
      droppedDealCount: p.droppedDealIds.length,
      rawClaimedPaise: p.rawClaimedPaise,
      payoutPaise: p.payoutPaise,
      countedTimeCostS: p.countedTimeCostS,
      flooredUp: p.flooredUp,
      cappedDown: p.cappedDown,
      sessionDurationS: p.sessionDurationS,
    };
  }
  return payload;
}

// ---------------------------------------------------------------------------
// Default fixture spec — exercises the runtime end-to-end WITHOUT a DB.
//
// Mirrors `buildDefaultGuessThePriceSpec` / `buildDefaultBatterySpec`: a 2-arm
// 50/50 A/B over `BEAT_THE_CLOCK_TEMPLATE_V1`, `control` baseline (neutral lever)
// vs `treatment` manipulation (one lever set — the H2 loud timer here, a clear,
// presentation-only contrast). Drives the whole flow until a DB-backed launch lands.
// ---------------------------------------------------------------------------

/** Build the default, template-valid Beat-the-Clock `BeatTheClockSpec`. A pure
 * builder over `BEAT_THE_CLOCK_TEMPLATE_V1` — the EXPERIMENT 2 config: `control`
 * (neutral, calm timer) vs `treatment` (the H2 LOUD timer, the counter-intuitive
 * lever), block size 2, 50/50, the CONTINUOUS primary outcome `earnedPaise` (sized
 * on the two-sample mean test, MDE 300 paise), the design-default 2-minute session
 * (#130, `BTC_DEFAULT_SESSION_DURATION_S`) and ₹20/₹60 bounds. This is the fixture
 * the runtime renders from until the DB-backed studio launch (#115) lands; it mirrors
 * `BEAT_THE_CLOCK_EXPERIMENT_2` so the live game IS the registered experiment. */
export function buildDefaultBeatTheClockSpec(): BeatTheClockSpec {
  return {
    templateId: "beat_the_clock.v1",
    arms: [
      { name: "control", role: "baseline", lever: { sortMode: "value", timerStyle: "calm" } },
      {
        name: "treatment",
        role: "manipulation",
        lever: { sortMode: "value", timerStyle: "loud" },
      },
    ],
    personaSchema: "beat_the_clock.persona.v1",
    behaviorSchema: "beat_the_clock.v1",
    sessionDurationS: BTC_DEFAULT_SESSION_DURATION_S,
    payoutBounds: { minPaise: BTC_DEFAULT_MIN_PAISE, maxPaise: BTC_DEFAULT_MAX_PAISE },
    randomization: { blockSize: 2, allocation: [0.5, 0.5] },
    // CONTINUOUS primary: `mde` is a MEAN DIFFERENCE in PAISE (450 = ₹4.50), not a
    // proportion. After the V2 payout uplift the sim σ rose to 1864 paise ⇒ requiredN
    // 540; planned 1116 clears it comfortably.
    power: { mde: 450, n: 1116, alpha: 0.05 },
    primaryOutcome: "earnedPaise",
  };
}
