import { z } from "zod";
import {
  buildSpecFromForm,
  buildBatterySpecFromForm,
  isBatteryForm,
  runPreFlightForForm,
  type StudioForm,
} from "../../../../lib/studioSpec";
import type { BatteryStudySpec, StudySpec } from "@senu/core/studio";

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
});

export type StudioLaunchBody = z.infer<typeof studioLaunchSchema>;

/** A passing launch carries the SERVER-BUILT, SERVER-GATED spec the route
 * persists — discriminated by `paradigm` so the route writes a single-outcome spec
 * via `launchStudySpec` or a battery spec via `launchBatterySpec`, never the wrong
 * persistence path. `spec` is internal to the route — not echoed to the client. */
export type StudioLaunchPass =
  | { paradigm: "single"; spec: StudySpec }
  | { paradigm: "battery"; spec: BatteryStudySpec };

export type StudioLaunchResult =
  | ({
      status: 200;
      pass: true;
      checks: ReturnType<typeof runPreFlightForForm>["checks"];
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
  if (isBatteryForm(form)) {
    return {
      status: 200,
      pass: true,
      paradigm: "battery",
      spec: buildBatterySpecFromForm(form),
      checks: result.checks,
    };
  }
  return {
    status: 200,
    pass: true,
    paradigm: "single",
    spec: buildSpecFromForm(form),
    checks: result.checks,
  };
}
