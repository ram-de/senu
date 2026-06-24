import { enqueueNewStudyAlerts, getGameTemplate } from "@senu/core";
import { createDb, createNotificationStore, seedDemo } from "@senu/db";
import { requireOperatorApi } from "../../../../lib/auth";
import { pwaBaseUrl } from "../../../../lib/env";
import { studySpecRepo } from "../../../../lib/stores";
import { handleStudioLaunch } from "./handler";

/**
 * Study Studio LAUNCH API (epic #87, build 5/5). POST the authored studio form →
 * the server RE-RUNS the pre-flight gate (`handleStudioLaunch` →
 * `runStudioPreFlight` → `preFlightCheck`) and refuses to launch when it blocks.
 * OPERATOR-GATED (defense in depth: the middleware default-denies the path, and
 * this also requires an operator session server-side).
 *
 * PR 5/5 discharges the PR4 `persistence_pending_pr5` deferral: on a PASS, the
 * SERVER-VALIDATED spec the handler returns (never the client's object) is
 * persisted via `studySpecRepo.launchStudySpec` — it mints the study row, inserts
 * a `study_specs` row, and points `studies.current_spec_id` at it, all in one
 * transaction — and the route returns `{ ok, launched: true, studyId, specId }`.
 *
 * The HMAC completion authority is untouched: the launched study carries the GTP
 * runtime's HMAC ref so `/api/complete` resolves the same secret the PWA submit
 * route signs with; a spec configures the game, never the payout.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Default payout/lifecycle knobs a Guess-the-Price launch mints its study row
 * with — mirrors the PWA's in-memory GTP fixture (stores.ts) so a DB-backed launch
 * behaves identically to the dev fixture: ₹40 base + ₹10 bonus, 20s min-time, the
 * GTP HMAC ref. The spec (arms/randomization/anchor) is authored; these are the
 * `studies`-table columns the spec does not own.
 */
const GTP_LAUNCH_DEFAULTS = {
  pricePaise: 4000n,
  bonusPaise: 1000n,
  minTimeS: 20,
  /** Env-var REF (not the secret) — the PWA submit route's `GUESS_THE_PRICE_HMAC`. */
  hmacSecretRef: "GUESS_THE_PRICE_HMAC",
} as const;

export async function POST(request: Request): Promise<Response> {
  const auth = await requireOperatorApi();
  if (!auth.ok) return auth.response;

  const raw = await request.json().catch(() => ({}));
  const result = handleStudioLaunch(raw);

  // 400 invalid / 422 blocked — the gate refused; never touch the DB.
  if (!result.pass) {
    return Response.json(result.body, { status: result.status });
  }

  // PASS — persist the SERVER-VALIDATED spec. The template (resolved + already
  // gate-validated as `template_known`) supplies the export codebook + arm set the
  // study row records; the spec supplies the design.
  const spec = result.spec;
  const template = getGameTemplate(spec.templateId);
  if (!template) {
    // Unreachable: a missing template would have BLOCKED the gate (template_known).
    // Guard defensively rather than insert a study with no codebook.
    return Response.json(
      { ok: false, reason: "blocked", checks: result.checks },
      { status: 422 },
    );
  }

  const launchName = `Study Studio · ${template.name} · ${new Date().toISOString()}`;
  const origin = pwaBaseUrl();

  // Ensure the shared cost/payout/cash ledger accounts exist BEFORE launching a
  // payable study — mirrors the `/api/operator/studies` create path. On a fresh DB
  // the participant submit's `applyCompletion` debits/credits these accounts (by
  // env id); without them the FIRST completion would roll back even though the
  // launch succeeded. Idempotent (a no-op once seeded).
  const dbUrlForSeed = process.env.DATABASE_URL;
  if (dbUrlForSeed) await seedDemo(createDb(dbUrlForSeed));

  const launched = await studySpecRepo().launchStudySpec(
    {
      name: launchName,
      title: template.name,
      // The first-party runtime URL for the freshly-minted study id.
      buildTaskUrl: (studyId) => new URL(`/game/${studyId}`, origin).toString(),
      pricePaise: GTP_LAUNCH_DEFAULTS.pricePaise,
      bonusPaise: GTP_LAUNCH_DEFAULTS.bonusPaise,
      minTimeS: GTP_LAUNCH_DEFAULTS.minTimeS,
      // The study's task-type codebook — enables the senu.export.v1 envelope.
      behaviorSchemaId: template.behaviorSchemaId,
      armField: "arm",
      armValues: template.capabilities.arms.map((a) => a.name),
      // CAP at the PREREGISTERED sample size (`spec.power.n` = the gate's plannedN):
      // the budget cap the operator was shown + powered for. Without it the study
      // would reserve/pay attempts past N (uncapped), overrunning the experiment +
      // payout budget. The task issuer stops issuing once `completed + live ≥ cap`.
      targetCompletions: spec.power.n,
      hmacSecretRef: GTP_LAUNCH_DEFAULTS.hmacSecretRef,
    },
    spec,
  );

  // Build #8: fan out opt-in WhatsApp "new study available" alerts — mirror the
  // `/api/operator/studies` create path so a Studio-launched study isn't silently
  // un-announced. BEST-EFFORT + off the critical path: it only enqueues `pending`
  // outbox rows (idempotent via the unique index); a separate drain sends them. A
  // fan-out failure must NEVER fail the (already-committed) launch.
  const dbUrl = process.env.DATABASE_URL;
  if (dbUrl) {
    try {
      await enqueueNewStudyAlerts(
        launched.studyId,
        createNotificationStore(createDb(dbUrl)),
      );
    } catch (err) {
      console.error("[studio] new-study alert fan-out failed:", err);
    }
  }

  return Response.json(
    {
      ok: true,
      launched: true,
      studyId: launched.studyId,
      specId: launched.specId,
      version: launched.version,
      checks: result.checks,
    },
    { status: 200 },
  );
}
