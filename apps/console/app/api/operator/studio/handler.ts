import { z } from "zod";
import { runStudioPreFlight, type StudioForm } from "../../../../lib/studioSpec";

/**
 * Study Studio LAUNCH handler (epic #87, build 4/5). The studio builder POSTs the
 * authored form; we re-run the REAL pre-flight gate (`runStudioPreFlight` →
 * `preFlightCheck`) SERVER-SIDE and refuse to launch when it blocks. The client's
 * own gate verdict is NEVER trusted — the client only renders a preview; the
 * server is the authority that decides whether a launch is permitted.
 *
 * Pure w.r.t. IO (mirrors the study-create handler): untrusted body in, a typed
 * `{ status, body }` out, no DB / no network. DB PERSISTENCE OF THE SPEC IS OUT
 * OF SCOPE — that is PR 5/5 (`study_specs` migration). On a passing gate this
 * handler returns an HONEST acknowledgement (`launched: false`,
 * `reason: "persistence_pending_pr5"`) and does NOT fake a write.
 *
 * TODO(PR 5/5, #87): persist the validated spec to `study_specs` and flip
 * `launched: true` once the migration + repo land. Until then a passing gate is
 * acknowledged but nothing is written.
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

export type StudioLaunchResult =
  | {
      status: 200;
      body: {
        ok: true;
        /** Always false in PR 4/5 — persistence is PR 5/5; never a faked write. */
        launched: false;
        reason: "persistence_pending_pr5";
        checks: ReturnType<typeof runStudioPreFlight>["checks"];
      };
    }
  | {
      status: 422;
      body: {
        ok: false;
        reason: "blocked";
        /** The server-computed checklist — the SAME `preFlightCheck` the UI ran. */
        checks: ReturnType<typeof runStudioPreFlight>["checks"];
      };
    }
  | {
      status: 400;
      body: { ok: false; reason: "invalid"; errors: string[] };
    };

/**
 * Validate the body, RE-RUN the pre-flight gate server-side, and gate the launch.
 *
 *  - off-schema body            → 400 invalid (with field errors)
 *  - gate blocks (any check)    → 422 blocked (refuses; returns the checklist)
 *  - gate passes                → 200 ok, launched:false (persistence is PR 5/5)
 *
 * The server NEVER trusts a client-supplied verdict — it recomputes the checklist
 * from the posted form and decides on `blocked` itself.
 */
export function handleStudioLaunch(raw: unknown): StudioLaunchResult {
  const parsed = studioLaunchSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      status: 400,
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
  const result = runStudioPreFlight(form);

  // SERVER-SIDE GATE: never trust the client. Recompute, and refuse on a block.
  if (result.blocked) {
    return {
      status: 422,
      body: { ok: false, reason: "blocked", checks: result.checks },
    };
  }

  // Gate passed. Persistence is PR 5/5 — acknowledge honestly, do NOT fake a write.
  // TODO(PR 5/5, #87): insert the spec into `study_specs` and flip launched:true.
  return {
    status: 200,
    body: {
      ok: true,
      launched: false,
      reason: "persistence_pending_pr5",
      checks: result.checks,
    },
  };
}
