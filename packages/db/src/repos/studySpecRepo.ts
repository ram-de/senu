import { and, eq, isNull } from "drizzle-orm";
import {
  getGameTemplate,
  parseBatterySpec,
  parseBeatTheClockSpec,
  parseStudySpec,
  type BatterySpecTemplate,
  type BatteryStudySpec,
  type BeatTheClockSpec,
  type BeatTheClockSpecTemplate,
  type StudySpec,
} from "@senu/core";
import type { SenuDatabase } from "../client.js";
import {
  attempts,
  studies,
  studySpecs,
  studyTargetingSpecs,
} from "../schema.js";

/**
 * Study Studio — the persistence seam for authored `StudySpec`s (epic #87,
 * build 5/5). This is the DB layer the console launch handler and the PWA runtime
 * lookup go through; it is the ONLY place the `study_specs` table + the
 * `studies.current_spec_id` pointer + the `attempts.play_started_at` clock are
 * written/read.
 *
 * IT NEVER TOUCHES THE PAYOUT AUTHORITY. A spec configures the game (arms,
 * randomization, anchor params); the HMAC completion path
 * (`verifyCompletion`/`applyCompletion`) and the existing Split-the-Loot study are
 * not read or written here. A launch only INSERTs game-config rows.
 */

/** The created study + its launched spec — what `launchStudySpec` returns. */
export interface LaunchStudySpecResult {
  studyId: string;
  specId: string;
  /** Monotonic per-study spec version (1 on the first launch). */
  version: number;
}

/** The fields needed to MINT a study row for a studio launch. The spec configures
 * the game; these configure the payout/lifecycle columns the `studies` table owns
 * (mirroring `CreateStudyInput`). The spec's `templateId` is the source of the
 * `studyTemplateId` denormalization — the caller passes the resolved values. */
export interface LaunchStudyInput {
  name: string;
  title: string;
  /**
   * Build the first-party game runtime URL for the NEW study id. The study id is
   * the DB-generated UUID, only known after insert — so the caller passes a builder
   * (`(studyId) => "<origin>/game/<studyId>"`) and the repo sets it in the same
   * transaction. MUST return an ABSOLUTE URL (`buildLaunchUrl` does `new URL(...)`).
   */
  buildTaskUrl: (studyId: string) => string;
  pricePaise: bigint;
  bonusPaise: bigint;
  minTimeS: number;
  /** The behavior export schema id (the study's task-type codebook). */
  behaviorSchemaId: string;
  armField: string;
  armValues: string[];
  targetCompletions: number | null;
  hmacSecretRef: string;
  /**
   * #121: launch the study with repeat participants allowed (default false). When
   * true, a participant who already completed may start + complete again, and the arm
   * is sticky per participant. Omitted/false ⇒ the standard one-completion-per-
   * participant study — a no-op for every existing launch path.
   */
  allowRepeatParticipants?: boolean;
  /**
   * Quality-as-eligibility minimums (epic #115): a per-dimension threshold map. When
   * NON-EMPTY, the launch transaction ALSO inserts a `study_targeting_specs` row
   * (version 1) for the freshly-minted study, ATOMICALLY with the study + spec — so a
   * launch can never commit a live study without its eligibility gate (the §8 v0
   * task-list filter + the fail-closed `startTask` write gate read it). Empty/omitted
   * ⇒ no targeting spec written (the study is open to all). The map is persisted
   * verbatim as the `minimums` jsonb; the caller MUST have cleaned it (only real
   * dimensions, θ∈[0,1]) — this layer persists, it does not re-validate the shape.
   */
  eligibilityMinimums?: Record<string, number>;
}

/** A study's CURRENT authored spec (config + provenance), resolved for the runtime. */
export interface CurrentStudySpec {
  specId: string;
  templateId: string;
  version: number;
  /** The validated `StudySpec` the runtime renders from. */
  spec: StudySpec;
}

/** A study's CURRENT authored BATTERY spec (epic #98), resolved for the battery
 * runtime. SEPARATE from `CurrentStudySpec` because a battery config validates
 * through `parseBatterySpec`, not `parseStudySpec` (they are different shapes). */
export interface CurrentBatterySpec {
  specId: string;
  templateId: string;
  version: number;
  /** The validated `BatteryStudySpec` the battery runtime renders from. */
  spec: BatteryStudySpec;
}

/** A study's CURRENT authored BEAT THE CLOCK spec (epic #115), resolved for the
 * Beat-the-Clock runtime. SEPARATE from the others because a Beat-the-Clock config
 * validates through `parseBeatTheClockSpec` (its own shape). */
export interface CurrentBeatTheClockSpec {
  specId: string;
  templateId: string;
  version: number;
  /** The validated `BeatTheClockSpec` the Beat-the-Clock runtime renders from. */
  spec: BeatTheClockSpec;
}

export interface StudySpecRepo {
  /**
   * Launch a study from a SERVER-VALIDATED spec: mint the study row, insert its
   * first `study_specs` row (version 1), and point `studies.current_spec_id` at
   * it — all in ONE transaction. The caller MUST have re-run `preFlightCheck`
   * (never trust the client); this layer persists, it does not re-gate the design.
   * `spec.templateId` becomes `studies.study_template_id`.
   */
  launchStudySpec(
    study: LaunchStudyInput,
    spec: StudySpec,
  ): Promise<LaunchStudySpecResult>;

  /**
   * Launch a BATTERY study (epic #98, build C/3) from a SERVER-VALIDATED
   * `BatteryStudySpec`: mint the study row, insert its first `study_specs` row
   * (version 1) under the battery template id, and point `studies.current_spec_id`
   * at it — all in ONE transaction, exactly like `launchStudySpec`. The persisted
   * `config` is the battery shape, so the study resolves on read via
   * `getCurrentBatterySpec` (whose `parseBatterySpec` re-validates it against the
   * curated trust root) and renders through the battery runtime — never the
   * single-outcome `getCurrentStudySpec`. The caller MUST have re-run
   * `preFlightCheckBattery` server-side (never trust the client); this layer
   * persists, it does not re-gate the design.
   */
  launchBatterySpec(
    study: LaunchStudyInput,
    spec: BatteryStudySpec,
  ): Promise<LaunchStudySpecResult>;

  /**
   * Launch a BEAT THE CLOCK study (epic #115) from a SERVER-VALIDATED
   * `BeatTheClockSpec`: mint the study row, insert its first `study_specs` row
   * (version 1) under the Beat-the-Clock template id, and point
   * `studies.current_spec_id` at it — all in ONE transaction, exactly like
   * `launchStudySpec`. The persisted `config` is the Beat-the-Clock shape, so the
   * study resolves on read via `getCurrentBeatTheClockSpec` (whose
   * `parseBeatTheClockSpec` re-validates it against the template trust root) and
   * renders through the Beat-the-Clock runtime. The caller MUST have re-run
   * `preFlightCheckBeatTheClock` server-side (never trust the client); this layer
   * persists, it does not re-gate. It NEVER touches the payout authority.
   */
  launchBeatTheClockSpec(
    study: LaunchStudyInput,
    spec: BeatTheClockSpec,
  ): Promise<LaunchStudySpecResult>;

  /**
   * Resolve a study's CURRENT spec by following `studies.current_spec_id`. Returns
   * null when the study is unknown or has no spec bound (the legacy/non-studio
   * path). The persisted `config` is re-validated through `parseStudySpec` on read
   * (defense in depth — a tampered row never reaches the runtime as a half-valid
   * object); an invalid stored config throws, exactly like an off-schema input.
   */
  getCurrentStudySpec(studyId: string): Promise<CurrentStudySpec | null>;

  /**
   * Resolve a study's CURRENT spec as a BATTERY spec (epic #98), following the same
   * `studies.current_spec_id` pointer. Returns null when the study is unknown, has
   * no bound spec, OR its template is not the battery template (so a single-outcome
   * study never resolves here, and a battery study never reaches `getCurrentStudySpec`
   * — whose `parseStudySpec` would throw on the battery shape). The stored config is
   * re-validated through `parseBatterySpec` on read (defense in depth).
   */
  getCurrentBatterySpec(studyId: string): Promise<CurrentBatterySpec | null>;

  /**
   * Resolve a study's CURRENT spec as a BEAT THE CLOCK spec (epic #115), following
   * the same `studies.current_spec_id` pointer. Returns null when the study is
   * unknown, has no bound spec, OR its template is not the Beat-the-Clock template
   * (so a non-BTC study never resolves here). The stored config is re-validated
   * through `parseBeatTheClockSpec` AGAINST THE TEMPLATE on read (defense in depth —
   * the lever dealId / opportunity-cost / payout-window checks must still hold, so a
   * drifted row is rejected loudly rather than rendered).
   */
  getCurrentBeatTheClockSpec(
    studyId: string,
  ): Promise<CurrentBeatTheClockSpec | null>;

  /**
   * Record the SERVER-side play-start for an attempt (by its one-time token),
   * idempotent FIRST-WRITE-WINS: a reload can't reset the clock to dodge the
   * fast-play floor. Multi-instance safe (a column, not a process-local map).
   */
  recordPlayStart(token: string, now?: Date): Promise<void>;

  /**
   * The SERVER-measured elapsed seconds since the recorded play-start for a token,
   * or 0 when none was recorded (a direct POST that never loaded the page → 0 →
   * rejected `too_fast`). Read from the `attempts.play_started_at` column.
   */
  serverPlayDurationS(token: string, now?: Date): Promise<number>;

  /**
   * #121: read a study's `allow_repeat_participants` flag. Used by the runtime to
   * decide the arm SEED — a repeat-enabled study's arm must be STICKY per participant
   * (not per attempt), so a returning participant always lands in the SAME arm. Reads
   * ONLY the flag (no secret resolution, no spec parse), so it is cheap + cannot throw
   * on a missing HMAC env. Returns false for an unknown / non-UUID study (the safe
   * default — token-seeded, single-attempt behaviour).
   */
  getStudyAllowRepeat(studyId: string): Promise<boolean>;
}

/** Canonical UUID shape — guards a non-UUID studyId before a uuid-column query. */
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The CANONICAL battery `GameTemplate` id (epic #98; bumped to v2 in D2). A
 * study whose current spec is this template resolves via `getCurrentBatterySpec`
 * (battery shape) + is re-validated against the v2 template envelope. */
const BATTERY_TEMPLATE_ID = "counter_intuition_battery.v2";

/**
 * EVERY battery template id ever written to `study_specs.template_id` — the
 * canonical v2 PLUS the legacy v1 it superseded. A row carrying ANY of these is a
 * BATTERY row, so the single-outcome `getCurrentStudySpec` must SKIP it (never feed
 * a battery config to `parseStudySpec`, which would throw). `getCurrentBatterySpec`
 * still re-validates against the v2 envelope, so a stale v1 row is rejected LOUDLY
 * there rather than silently mis-parsed as a single-outcome study (codex P2). In
 * practice no v1 battery row was ever persisted (the battery was never launched
 * before D2 — no seed/migration writes one), so this is belt-and-suspenders. */
const BATTERY_TEMPLATE_IDS: ReadonlySet<string> = new Set([
  BATTERY_TEMPLATE_ID,
  "counter_intuition_battery.v1",
]);

/** The battery template's envelope, for re-validating a persisted battery spec on
 * read (codex P2): the curated-item TRUST ROOT check + schema-id match must hold,
 * not just structural well-formedness — the export/runtime constants are hard-keyed
 * to the curated items, so a drifted DB row must be rejected, never rendered/signed. */
function batterySpecTemplate(): BatterySpecTemplate | undefined {
  const t = getGameTemplate(BATTERY_TEMPLATE_ID);
  if (!t) return undefined;
  return {
    id: t.id,
    behaviorSchemaId: t.behaviorSchemaId,
    personaSchemaId: t.personaSchemaId,
    capabilities: t.capabilities,
  };
}

/** The canonical Beat-the-Clock template id (epic #115). A row carrying it is a
 * Beat-the-Clock row, so the single-outcome `getCurrentStudySpec` must SKIP it. */
const BEAT_THE_CLOCK_TEMPLATE_ID = "beat_the_clock.v1";

/** The Beat-the-Clock template's envelope, for re-validating a persisted BTC spec on
 * read: the lever dealId references, the opportunity-cost invariant, and the
 * payout-window / schema-id checks must hold, not just structural well-formedness —
 * the runtime/payout read the template pool, so a drifted DB row must be rejected. */
function beatTheClockSpecTemplate(): BeatTheClockSpecTemplate | undefined {
  const t = getGameTemplate(BEAT_THE_CLOCK_TEMPLATE_ID);
  if (!t) return undefined;
  return {
    id: t.id,
    behaviorSchemaId: t.behaviorSchemaId,
    personaSchemaId: t.personaSchemaId,
    capabilities: t.capabilities,
  };
}

export function createStudySpecRepo(db: SenuDatabase): StudySpecRepo {
  /**
   * The shared launch transaction for BOTH the single-outcome and battery paths:
   * mint the study row, insert its first `study_specs` row (version 1) with the
   * given config + template id, and point `studies.current_spec_id` at it. The
   * config is persisted verbatim (jsonb) and re-validated on READ against its
   * shape (`parseStudySpec` / `parseBatterySpec`), so the single insert path is
   * spec-shape-agnostic. The caller passes the already-gated config + its template
   * id; this layer persists, it does not re-gate.
   */
  async function launch(
    study: LaunchStudyInput,
    templateId: string,
    config: StudySpec | BatteryStudySpec | BeatTheClockSpec,
  ): Promise<LaunchStudySpecResult> {
    return db.transaction(async (tx) => {
      const [studyRow] = await tx
        .insert(studies)
        .values({
          name: study.name,
          title: study.title,
          mode: "experiment",
          // Placeholder; rewritten to `<origin>/game/<id>` below once the DB has
          // minted the id. NOT NULL, so it can't be inserted empty.
          taskUrl: "about:blank",
          pricePaise: study.pricePaise,
          bonusPaise: study.bonusPaise,
          behaviorSchemaId: study.behaviorSchemaId,
          // The studio launch denormalizes the template id onto the study row;
          // `current_spec_id` (set below) is the authoritative pointer.
          studyTemplateId: templateId,
          armField: study.armField,
          armValues: study.armValues,
          minTimeS: study.minTimeS,
          targetCompletions: study.targetCompletions,
          hmacSecretRef: study.hmacSecretRef,
          // #121: persist the repeat flag on the study row (default false ⇒ no-op).
          allowRepeatParticipants: study.allowRepeatParticipants ?? false,
        })
        .returning({ id: studies.id });
      if (!studyRow) throw new Error("failed to insert study");
      const studyId = studyRow.id;

      // First launched version of a freshly-minted study is version 1.
      const version = 1;
      const [specRow] = await tx
        .insert(studySpecs)
        .values({
          studyId,
          templateId,
          version,
          config,
        })
        .returning({ id: studySpecs.id });
      if (!specRow) throw new Error("failed to insert study spec");

      // Point the study at its live spec AND set the now-known task URL.
      await tx
        .update(studies)
        .set({
          currentSpecId: specRow.id,
          taskUrl: study.buildTaskUrl(studyId),
        })
        .where(eq(studies.id, studyId));

      // QUALITY-AS-ELIGIBILITY (epic #115): when the launch carries eligibility
      // minimums, insert the study's targeting spec (version 1) IN THE SAME
      // TRANSACTION as the study + spec. Atomicity matters: if this insert failed
      // outside the transaction, the study would already be LIVE and `listAvailableTasks`
      // / `isEligibleForStudy` treat "no spec" as open-to-all — a silently ungated
      // launch. Committing it together makes a launch all-or-nothing: either the study
      // is live WITH its gate, or nothing is written. Empty ⇒ no gate (skip the insert).
      const minimums = study.eligibilityMinimums;
      if (minimums && Object.keys(minimums).length > 0) {
        await tx.insert(studyTargetingSpecs).values({
          studyId,
          specVersion: 1,
          minimums,
        });
      }

      return { studyId, specId: specRow.id, version };
    });
  }

  return {
    async launchStudySpec(study, spec) {
      return launch(study, spec.templateId, spec);
    },

    async launchBatterySpec(study, spec) {
      return launch(study, spec.templateId, spec);
    },

    async launchBeatTheClockSpec(study, spec) {
      return launch(study, spec.templateId, spec);
    },

    async getCurrentStudySpec(studyId) {
      // `studies.id` is a uuid column — a non-UUID studyId (e.g. a fixture slug or
      // a garbage path segment) would make Postgres throw on the cast. Treat a
      // malformed id as "not found" (null) so the runtime 404s cleanly instead.
      if (!UUID_RE.test(studyId)) return null;
      const [studyRow] = await db
        .select({
          currentSpecId: studies.currentSpecId,
          templateId: studies.studyTemplateId,
        })
        .from(studies)
        .where(eq(studies.id, studyId));
      if (!studyRow || !studyRow.currentSpecId) return null;

      const [specRow] = await db
        .select({
          id: studySpecs.id,
          templateId: studySpecs.templateId,
          version: studySpecs.version,
          config: studySpecs.config,
        })
        .from(studySpecs)
        .where(eq(studySpecs.id, studyRow.currentSpecId));
      if (!specRow) return null;

      // A battery study must NOT resolve through here — `parseStudySpec` would
      // throw on the battery config shape. ANY battery template id (v2 OR the
      // legacy v1) skips, so a row from before the D2 id bump is never mis-parsed
      // as a single-outcome study; the battery template resolves via
      // `getCurrentBatterySpec` instead (codex P2).
      if (BATTERY_TEMPLATE_IDS.has(specRow.templateId)) return null;
      // A Beat-the-Clock study must NOT resolve here either — its config is the BTC
      // shape, which `parseStudySpec` would throw on. It resolves via
      // `getCurrentBeatTheClockSpec` (epic #115).
      if (specRow.templateId === BEAT_THE_CLOCK_TEMPLATE_ID) return null;

      // Re-validate the stored config on read — a tampered/legacy row never
      // reaches the runtime half-valid (throws, like an off-schema input).
      const spec = parseStudySpec(specRow.config);
      return {
        specId: specRow.id,
        templateId: specRow.templateId,
        version: specRow.version,
        spec,
      };
    },

    async getCurrentBatterySpec(studyId) {
      if (!UUID_RE.test(studyId)) return null;
      const [studyRow] = await db
        .select({ currentSpecId: studies.currentSpecId })
        .from(studies)
        .where(eq(studies.id, studyId));
      if (!studyRow || !studyRow.currentSpecId) return null;

      const [specRow] = await db
        .select({
          id: studySpecs.id,
          templateId: studySpecs.templateId,
          version: studySpecs.version,
          config: studySpecs.config,
        })
        .from(studySpecs)
        .where(eq(studySpecs.id, studyRow.currentSpecId));
      if (!specRow) return null;
      // Only a battery row resolves here — a single-outcome study's config is not a
      // battery shape. ANY battery template id (v2 OR legacy v1) is recognized so a
      // pre-D2 row is routed to the battery resolver, where `parseBatterySpec`
      // re-validates it against the v2 envelope and rejects a stale/drifted v1 row
      // LOUDLY rather than letting it silently fall through to the GTP parser (codex P2).
      if (!BATTERY_TEMPLATE_IDS.has(specRow.templateId)) return null;

      // Re-validate on read AGAINST THE TEMPLATE (codex P2): not just structural
      // well-formedness but the curated-item TRUST-ROOT + schema-id checks — a
      // stored row with this template id but drifted item ids/copy/outcome/schemas
      // would otherwise render + sign while the export/runtime constants (keyed to
      // the curated items) drop or mislabel outcomes. Throws like an off-schema
      // input. (The template should always resolve; if it somehow can't, fall back
      // to the structural check rather than silently skipping validation.)
      const spec = parseBatterySpec(specRow.config, batterySpecTemplate());
      return {
        specId: specRow.id,
        templateId: specRow.templateId,
        version: specRow.version,
        spec,
      };
    },

    async getCurrentBeatTheClockSpec(studyId) {
      if (!UUID_RE.test(studyId)) return null;
      const [studyRow] = await db
        .select({ currentSpecId: studies.currentSpecId })
        .from(studies)
        .where(eq(studies.id, studyId));
      if (!studyRow || !studyRow.currentSpecId) return null;

      const [specRow] = await db
        .select({
          id: studySpecs.id,
          templateId: studySpecs.templateId,
          version: studySpecs.version,
          config: studySpecs.config,
        })
        .from(studySpecs)
        .where(eq(studySpecs.id, studyRow.currentSpecId));
      if (!specRow) return null;
      // Only a Beat-the-Clock row resolves here — a single-outcome / battery config
      // is not a BTC shape (and is routed to its own resolver).
      if (specRow.templateId !== BEAT_THE_CLOCK_TEMPLATE_ID) return null;

      // Re-validate on read AGAINST THE TEMPLATE: not just structural well-formedness
      // but the lever dealId references, opportunity-cost invariant, and payout-window
      // / schema-id checks — the runtime + payout read the template pool, so a drifted
      // row must be rejected loudly rather than rendered/paid against. Throws like an
      // off-schema input. (The template should always resolve; if it somehow can't,
      // fall back to the structural check rather than silently skipping validation.)
      const spec = parseBeatTheClockSpec(
        specRow.config,
        beatTheClockSpecTemplate(),
      );
      return {
        specId: specRow.id,
        templateId: specRow.templateId,
        version: specRow.version,
        spec,
      };
    },

    async recordPlayStart(token, now = new Date()) {
      // FIRST-WRITE-WINS: only set when still null, so a reload can't reset the
      // clock. The `IS NULL` WHERE guard makes it a single atomic UPDATE — no
      // read-then-write race across instances (the column, not a process map, is
      // the authority). `token` is UNIQUE, so at most one row matches.
      await db
        .update(attempts)
        .set({ playStartedAt: now })
        .where(and(eq(attempts.token, token), isNull(attempts.playStartedAt)));
    },

    async serverPlayDurationS(token, now = new Date()) {
      // `token` is UNIQUE, so this resolves at most one attempt row.
      const [row] = await db
        .select({ playStartedAt: attempts.playStartedAt })
        .from(attempts)
        .where(eq(attempts.token, token));
      const start = row?.playStartedAt;
      if (!start) return 0;
      return Math.max(0, Math.floor((now.getTime() - start.getTime()) / 1000));
    },

    async getStudyAllowRepeat(studyId) {
      // Guard the uuid column against a non-UUID id (fixture slug / garbage path)
      // exactly like the spec resolvers — a malformed id reads as "not repeat".
      if (!UUID_RE.test(studyId)) return false;
      const [row] = await db
        .select({ allowRepeat: studies.allowRepeatParticipants })
        .from(studies)
        .where(eq(studies.id, studyId));
      return row?.allowRepeat ?? false;
    },
  };
}
