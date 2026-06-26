import { z } from "zod";
import {
  buildSpecFromForm,
  buildBatterySpecFromForm,
  buildBeatTheClockSpecFromForm,
  buildEligibilityMinimums,
  isBatteryForm,
  isBtcForm,
  runPreFlightForForm,
  type StudioForm,
} from "../../../../lib/studioSpec";
import {
  QUALITY_DIMENSIONS,
  BTC_DEFAULT_SESSION_DURATION_S,
  BTC_DEFAULT_MIN_PAISE,
  BTC_DEFAULT_MAX_PAISE,
  type BatteryStudySpec,
  type BeatTheClockSpec,
  type StudySpec,
} from "@senu/core/studio";

/**
 * Study Studio LAUNCH handler (epic #87, build 5/5). The studio builder POSTs the
 * authored form; we re-run the REAL pre-flight gate (`runStudioPreFlight` →
 * `preFlightCheck`) SERVER-SIDE and refuse to launch when it blocks. The client's
 * own gate verdict is NEVER trusted — the client only renders a preview; the
 * server is the authority that decides whether a launch is permitted.
 *
 * Pure w.r.t. IO (mirrors the study-create handler): untrusted body in, a typed
 * decision out, no DB / no network. On a PASS it returns the SERVER-BUILT,
 * SERVER-VALIDATED `StudySpec` (`spec`) so the route — which owns the DB — can
 * persist it to `study_specs` and flip `launched: true`. The route NEVER persists
 * a client-supplied spec; only the one this handler built + the gate accepted.
 *
 * PR 5/5 discharges the PR4 `persistence_pending_pr5` deferral: the route inserts
 * the study + a `study_specs` row, points `studies.current_spec_id` at it, and
 * returns `{ ok, launched: true, studyId, specId }`. This handler stays pure so it
 * remains unit-testable with no DB.
 */

/** A bilingual lever copy string (the urgency-badge label) on the wire. */
const btcLocalizedTextSchema = z.object({
  en: z.string(),
  ta: z.string().optional(),
});

/** Zod shape for the Beat-the-Clock treatment lever on the wire (epic #115). All
 * presentation-only — there is NO payout/deal-value field on a lever, so an arm
 * cannot move money through it (the firewall is structural). Mirrors the core
 * `leverSchema`; the spec validator (`preFlightCheckBeatTheClock`) is the authority
 * that re-checks dealId references + the manipulation contrast. */
const btcLeverSchema = z.object({
  sortMode: z.enum(["value", "efficiency"]),
  timerStyle: z.enum(["calm", "loud"]),
  savingsFraming: z.boolean().optional(),
  urgencyBadge: z
    .object({ dealId: z.string().min(1), label: btcLocalizedTextSchema })
    .optional(),
  decoy: z
    .object({ enabled: z.boolean(), targetDealId: z.string().min(1) })
    .optional(),
});

/** A curated deal on the wire (value/time editable within bounds; id/copy pinned). */
const btcDealSchema = z.object({
  id: z.string().min(1),
  name: btcLocalizedTextSchema,
  emoji: z.string().min(1),
  valuePaise: z.number().finite(),
  timeCostS: z.number().finite(),
});

/** The quality-as-eligibility minimums on the wire (epic #115): a per-dimension
 * threshold map. Keys MUST be real quality dimensions; values are thresholds in
 * [0,1]. Defensively rejected at the boundary so a malformed eligibility body 400s
 * rather than persisting a junk targeting spec; the gate-side `buildEligibilityMinimums`
 * additionally drops anything off-spec. Defaults to `{}` (no eligibility gate). */
const eligibilityMinimumsSchema = z
  .record(
    z.enum(QUALITY_DIMENSIONS as unknown as [string, ...string[]]),
    z.number().gte(0).lte(1),
  )
  .default({});

/** Zod shape for the studio form on the wire (the flat builder knobs). */
export const studioLaunchSchema = z.object({
  templateId: z.string().trim().min(1),
  // A blank anchor is NOT a schema error here — it is a GATE block. The
  // `anchor_authored` pre-flight row (runStudioPreFlight) is the single authority
  // that rejects a missing anchor, so the client preview and the server re-run
  // agree (422 blocked), instead of the schema 400ing on a path the displayed
  // gate showed as passing (codex P2). We still coerce to a string.
  anchorLabel: z.string(),
  // The baseline (calm) allocation share is a strict open-interval probability:
  // the urgent arm gets the remainder, so a share outside (0,1) can't form two
  // strictly-positive weights that sum to 1. Reject it at the request boundary
  // (400) rather than letting the bridge normalize it — the gate stays the
  // validator, and `buildSpecFromForm` passes the value through unmodified.
  baselineShare: z.number().gt(0).lt(1),
  blockSize: z.number().finite(),
  mde: z.number().finite(),
  plannedN: z.number().finite(),
  alpha: z.number().finite(),
  reachableN: z.number().finite(),
  hasComprehensionCheck: z.boolean(),
  copyStrings: z.array(z.string()).default([]),

  // Beat the Clock (epic #115) — read only on the BTC paradigm; the GTP/battery
  // forms omit them (the .default()s keep those bodies valid). The CONTROL arm's
  // lever is never on the wire — it is always the neutral lever, fixed server-side
  // in `buildBeatTheClockSpecFromForm`, so a client can't author a manipulation onto
  // the baseline arm. Only the treatment lever + the arm-invariant payout/session/
  // pool come from the wire, and the spec validator re-checks all of them.
  btcTreatmentLever: btcLeverSchema.default({
    sortMode: "value",
    timerStyle: "loud",
  }),
  btcMinPaise: z.number().finite().default(BTC_DEFAULT_MIN_PAISE),
  btcMaxPaise: z.number().finite().default(BTC_DEFAULT_MAX_PAISE),
  btcSessionDurationS: z.number().finite().default(BTC_DEFAULT_SESSION_DURATION_S),
  btcDeals: z.array(btcDealSchema).default([]),
  // BTC's CONTINUOUS-primary mean-difference MDE in PAISE (Experiment 2) — sized on
  // the two-sample MEAN test, NOT the proportion `mde`. Default ₹4.50 (450 paise) —
  // the V2-uplift Experiment 2 MDE (σ rose with the ₹43-mean pool).
  btcMeanMdePaise: z.number().finite().default(450),

  // Quality-as-eligibility (epic #115) — every paradigm. Persisted as the study's
  // targeting-spec minimums; the §8 v0 task-list filter gates eligibility on them.
  eligibilityMinimums: eligibilityMinimumsSchema,

  // Allow repeat participants (#121) — every paradigm. DEFAULT false (a GTP/battery
  // form that omits it stays valid + non-repeatable). Persisted on the study row; the
  // start/reservation + verify paths read it to allow a returning participant to play
  // again (with a sticky-per-participant arm).
  allowRepeatParticipants: z.boolean().default(false),
});

export type StudioLaunchBody = z.infer<typeof studioLaunchSchema>;

/** A passing launch carries the SERVER-BUILT, SERVER-GATED spec the route
 * persists — discriminated by `paradigm` so the route writes a single-outcome spec
 * via `launchStudySpec`, a battery spec via `launchBatterySpec`, or a Beat-the-Clock
 * spec via `launchBeatTheClockSpec`, never the wrong persistence path. `spec` is
 * internal to the route — not echoed to the client. */
export type StudioLaunchPass =
  | { paradigm: "single"; spec: StudySpec }
  | { paradigm: "battery"; spec: BatteryStudySpec }
  | { paradigm: "beatTheClock"; spec: BeatTheClockSpec };

export type StudioLaunchResult =
  | ({
      status: 200;
      pass: true;
      checks: ReturnType<typeof runPreFlightForForm>["checks"];
      /** The SERVER-CLEANED quality-as-eligibility minimums (epic #115) the route
       * persists as the study's targeting spec. Empty ⇒ no eligibility gate. Built
       * server-side from the gated form, never a client object. */
      eligibilityMinimums: Record<string, number>;
      /** #121: persist repeat participants allowed on the study row. From the gated
       * form (schema-validated), default false. */
      allowRepeatParticipants: boolean;
    } & StudioLaunchPass)
  | {
      status: 422;
      pass: false;
      body: {
        ok: false;
        reason: "blocked";
        /** The server-computed checklist — the SAME pre-flight gate the UI ran
         * (single-outcome OR battery, per the posted paradigm). */
        checks: ReturnType<typeof runPreFlightForForm>["checks"];
      };
    }
  | {
      status: 400;
      pass: false;
      body: { ok: false; reason: "invalid"; errors: string[] };
    };

/**
 * Validate the body, RE-RUN the pre-flight gate server-side, and gate the launch.
 *
 *  - off-schema body            → 400 invalid (with field errors)
 *  - gate blocks (any check)    → 422 blocked (refuses; returns the checklist)
 *  - gate passes                → 200 pass, carrying the SERVER-VALIDATED spec for
 *                                 the route to persist (never the client's object)
 *
 * The server NEVER trusts a client-supplied verdict — it recomputes the checklist
 * from the posted form and decides on `blocked` itself. The `spec` returned on a
 * pass is BUILT server-side from the (already schema-validated) form and accepted
 * by the gate, so the route persists exactly what `preFlightCheck` approved.
 */
export function handleStudioLaunch(raw: unknown): StudioLaunchResult {
  const parsed = studioLaunchSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      status: 400,
      pass: false,
      body: {
        ok: false,
        reason: "invalid",
        errors: parsed.error.issues.map(
          (i) => `${i.path.join(".") || "(root)"}: ${i.message}`,
        ),
      },
    };
  }

  const form: StudioForm = parsed.data;
  // DISPATCH on the posted paradigm: a battery is gated by `preFlightCheckBattery`,
  // everything else by the single-outcome `preFlightCheck`. `runPreFlightForForm`
  // is the SAME dispatch the client preview uses, so the displayed gate and this
  // server re-run agree per paradigm (no client/server gate divergence).
  const result = runPreFlightForForm(form);

  // SERVER-SIDE GATE: never trust the client. Recompute, and refuse on a block.
  if (result.blocked) {
    return {
      status: 422,
      pass: false,
      body: { ok: false, reason: "blocked", checks: result.checks },
    };
  }

  // Gate passed. Build the spec server-side from the gated form — the EXACT object
  // the matching gate validated (each `run*PreFlight` builds the spec internally),
  // so the route persists what the gate approved, never a client object. The route
  // does the DB write (the paradigm-matched persistence path) + returns the ids.
  //
  // The quality-as-eligibility minimums are CLEANED server-side too (never the
  // client's raw map) so the route persists exactly the validated targeting spec.
  const eligibilityMinimums = buildEligibilityMinimums(form);
  // #121: the schema-validated repeat flag (default false). Carried to the route to
  // persist on the study row — it is paradigm-agnostic (every paradigm honours it).
  const allowRepeatParticipants = form.allowRepeatParticipants;

  if (isBtcForm(form)) {
    return {
      status: 200,
      pass: true,
      paradigm: "beatTheClock",
      spec: buildBeatTheClockSpecFromForm(form),
      checks: result.checks,
      eligibilityMinimums,
      allowRepeatParticipants,
    };
  }
  if (isBatteryForm(form)) {
    return {
      status: 200,
      pass: true,
      paradigm: "battery",
      spec: buildBatterySpecFromForm(form),
      checks: result.checks,
      eligibilityMinimums,
      allowRepeatParticipants,
    };
  }
  return {
    status: 200,
    pass: true,
    paradigm: "single",
    spec: buildSpecFromForm(form),
    checks: result.checks,
    eligibilityMinimums,
    allowRepeatParticipants,
  };
}
