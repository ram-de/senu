import {
  enqueueNewStudyAlerts,
  getGameTemplate,
  BATTERY_ARM_VALUES,
} from "@senu/core";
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

/**
 * Default payout/lifecycle knobs a Counter-Intuition Battery launch (epic #98)
 * mints its study row with — mirrors the PWA's in-memory battery fixture (₹40 base
 * + ₹10 bonus, 30s min-time — a slightly higher floor than GTP for the six choices
 * + persona block). The arm set is the constant `["battery"]` top-level arm
 * (`BATTERY_ARM_VALUES`); the per-item arms live in the signed payload. The battery
 * resolves its OWN HMAC secret ref, never the GTP/Split-the-Loot secret.
 */
const BATTERY_LAUNCH_DEFAULTS = {
  pricePaise: 4000n,
  bonusPaise: 1000n,
  minTimeS: 30,
  /** Env-var REF (not the secret) — MUST match the PWA battery submit route's
   * `COUNTER_INTUITION_BATTERY_HMAC` (the constant the battery runtime signs under),
   * so `/api/complete` resolves the same secret a DB-backed battery completion is
   * signed with. A literal (mirrors `GTP_LAUNCH_DEFAULTS.hmacSecretRef`); core does
   * not export the ref name — the PWA owns it. */
  hmacSecretRef: "COUNTER_INTUITION_BATTERY_HMAC",
} as const;

/**
 * Default payout/lifecycle knobs a Beat the Clock launch (epic #115) mints its study
 * row with — mirrors the PWA's in-memory Beat-the-Clock fixture. The realized payout
 * is computed server-side from the CLAIMED deals clamped to the spec's `payoutBounds`
 * (the firewall, #113); `pricePaise`/`bonusPaise` are the study-row columns the
 * `studies` table owns (the floor/headline), NOT the per-session realized amount. The
 * top-level arm field is `arm` over the role-named control/treatment set. Beat the
 * Clock resolves its OWN HMAC secret ref (the PWA Beat-the-Clock submit route signs
 * under it), never the GTP/battery/Split-the-Loot secret.
 */
const BEAT_THE_CLOCK_LAUNCH_DEFAULTS = {
  pricePaise: 2000n,
  bonusPaise: 0n,
  minTimeS: 30,
  /** Env-var REF (not the secret) — MUST match the PWA Beat-the-Clock submit route's
   * `BEAT_THE_CLOCK_HMAC` (the constant the BTC runtime signs under), so
   * `/api/complete` resolves the same secret a DB-backed BTC completion is signed
   * with. A literal (mirrors the other defaults); core does not export the ref name. */
  hmacSecretRef: "BEAT_THE_CLOCK_HMAC",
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

  // The fields the `studies` table owns differ by paradigm: a battery signs under
  // the constant `["battery"]` arm + its own HMAC ref, while GTP uses its
  // role-named calm/urgent arms + the GTP HMAC ref. The spec's `power.n` (the
  // gate's plannedN) is the preregistered cap for BOTH. `targetCompletions` caps
  // issuance at N so the study never reserves/pays attempts past the powered budget.
  const launchInputCommon = {
    name: launchName,
    title: template.name,
    // The first-party runtime URL for the freshly-minted study id.
    buildTaskUrl: (studyId: string) =>
      new URL(`/game/${studyId}`, origin).toString(),
    // The study's task-type codebook — enables the senu.export.v1 envelope.
    behaviorSchemaId: template.behaviorSchemaId,
    armField: "arm",
    targetCompletions: spec.power.n,
    // QUALITY-AS-ELIGIBILITY (epic #115): the SERVER-CLEANED minimums (built by the
    // handler from the gated form, never a client object). Threaded into the launch
    // so the targeting spec is written ATOMICALLY with the study + spec — a launch
    // can never commit a live study without its eligibility gate. Empty ⇒ open to all.
    eligibilityMinimums: result.eligibilityMinimums,
    // ALLOW REPEAT PARTICIPANTS (#121): persisted on the study row in the SAME launch
    // transaction. Default false ⇒ the standard one-completion-per-participant study.
    allowRepeatParticipants: result.allowRepeatParticipants,
  };

  const repo = studySpecRepo();
  const launched =
    result.paradigm === "battery"
      ? await repo.launchBatterySpec(
          {
            ...launchInputCommon,
            pricePaise: BATTERY_LAUNCH_DEFAULTS.pricePaise,
            bonusPaise: BATTERY_LAUNCH_DEFAULTS.bonusPaise,
            minTimeS: BATTERY_LAUNCH_DEFAULTS.minTimeS,
            // The battery signs under the constant top-level `["battery"]` arm; the
            // per-item arms live in the payload (not the study's headline arm set).
            armValues: [...BATTERY_ARM_VALUES],
            hmacSecretRef: BATTERY_LAUNCH_DEFAULTS.hmacSecretRef,
          },
          result.spec,
        )
      : result.paradigm === "beatTheClock"
        ? await repo.launchBeatTheClockSpec(
            {
              ...launchInputCommon,
              pricePaise: BEAT_THE_CLOCK_LAUNCH_DEFAULTS.pricePaise,
              bonusPaise: BEAT_THE_CLOCK_LAUNCH_DEFAULTS.bonusPaise,
              minTimeS: BEAT_THE_CLOCK_LAUNCH_DEFAULTS.minTimeS,
              // The role-named control/treatment arm set; the realized payout is
              // server-recomputed from claimed deals (never the arm — the firewall).
              armValues: template.capabilities.arms.map((a) => a.name),
              hmacSecretRef: BEAT_THE_CLOCK_LAUNCH_DEFAULTS.hmacSecretRef,
            },
            result.spec,
          )
        : await repo.launchStudySpec(
            {
              ...launchInputCommon,
              pricePaise: GTP_LAUNCH_DEFAULTS.pricePaise,
              bonusPaise: GTP_LAUNCH_DEFAULTS.bonusPaise,
              minTimeS: GTP_LAUNCH_DEFAULTS.minTimeS,
              armValues: template.capabilities.arms.map((a) => a.name),
              hmacSecretRef: GTP_LAUNCH_DEFAULTS.hmacSecretRef,
            },
            result.spec,
          );

  // QUALITY-AS-ELIGIBILITY (epic #115): the study's targeting spec was written
  // ATOMICALLY inside the launch transaction (via `eligibilityMinimums` on the launch
  // input), so by here the study is live WITH its eligibility gate or nothing was
  // committed — no window in which a live study exists without its gate. The §8 v0
  // task-list filter (`listAvailableTasks`) AND the fail-closed `startTask` write gate
  // (`isEligibleForStudy`) both read it. Quality determines eligibility, never a
  // post-hoc rank, and never a payment authority.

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
