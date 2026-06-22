/**
 * Respondent QUALITY scoring — domain types + the read/write store seam
 * (issue #43, epic #48). research/respondent-quality-scoring.md §2/§3/§5.
 *
 * This module is PURE types + an interface — NO IO. The Drizzle implementation
 * (`createQualityStore`) lives in `@senu/db`; in-memory fakes back the tests.
 * This mirrors the admission seam exactly (domain types + store interface in
 * `@senu/core`, Drizzle impl in `@senu/db`).
 *
 * SCHEMA-ONLY FOUNDATION: this ticket adds the tables + the typed seam later
 * tickets (#44/#46) wire into. NOTHING in the live onboarding/completion/task
 * flow reads or writes through this seam yet. `verifyCompletion` stays the sole
 * payment authority — the quality score only ever ROUTES invitations, it never
 * makes a payment or a "significant decision solely by the score" (DPDP §6).
 *
 * The core principle (both councils, §0): quality is STUDY-RELATIVE — there are
 * no good/bad respondents. A profile is a per-dimension `{mean, confidence}`
 * vector; a study declares demand as a targeting spec; a matching engine joins
 * them. The score's job is routing, never judgment.
 */

// ---------------------------------------------------------------------------
// Dimensions (§2) — the orthogonal routing axes. MUST match the
// `quality_dimension` pg enum in @senu/db's schema (same order, same values).
// Language is TWO SEPARATE axes (Tamil / English). Demographics are quota/
// context, NOT dimensions — they are deliberately absent.
// ---------------------------------------------------------------------------

export type QualityDimension =
  | "identity_confidence"
  | "protocol_adherence"
  | "attentive_deliberateness"
  | "language_comfort_ta"
  | "language_comfort_en"
  | "expressive_richness"
  | "local_context_salience"
  | "reliability"
  | "device_session_stability"
  | "experimental_neutrality";

/** The dimensions as a runtime array (same order as the enum). */
export const QUALITY_DIMENSIONS: readonly QualityDimension[] = [
  "identity_confidence",
  "protocol_adherence",
  "attentive_deliberateness",
  "language_comfort_ta",
  "language_comfort_en",
  "expressive_richness",
  "local_context_salience",
  "reliability",
  "device_session_stability",
  "experimental_neutrality",
] as const;

// ---------------------------------------------------------------------------
// Profile (§3 Beta-Binomial / §5 participant_quality_profiles)
// ---------------------------------------------------------------------------

/**
 * A per-(participant, dimension) Bayesian quality profile. `alpha`/`beta` are the
 * Beta posterior params; `mean = alpha/(alpha+beta)`, and `confidence` grows with
 * effective sample size — surfaced SEPARATELY from the point estimate (§3) so a
 * fresh respondent is mechanically UNCERTAIN, never BAD. `traitMean`/`recentMean`
 * are the stable-trait vs decaying-state split (null until distinguished).
 * `sourceMix` is an opaque jsonb breakdown of the evidence's provenance.
 */
export interface QualityProfile {
  participantId: string;
  dimension: QualityDimension;
  mean: number;
  confidence: number;
  alpha: number;
  beta: number;
  traitMean: number | null;
  recentMean: number | null;
  lastObservedAt: Date | null;
  sourceMix: Record<string, unknown>;
}

/**
 * The fields an upsert writes for a profile. `participantId` + `dimension` are the
 * composite key; the rest are the posterior state. `traitMean`/`recentMean`/
 * `lastObservedAt` are optional (the unobserved prior leaves them null).
 */
export interface UpsertQualityProfileInput {
  participantId: string;
  dimension: QualityDimension;
  mean: number;
  confidence: number;
  alpha: number;
  beta: number;
  traitMean?: number | null;
  recentMean?: number | null;
  lastObservedAt?: Date | null;
  sourceMix?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Observation (§5 quality_observations) — APPEND-ONLY audit log
// ---------------------------------------------------------------------------

/**
 * One append-only quality-signal observation — the DPDP "right to explanation"
 * substrate (§5): every profile score reconstructible from these rows, never
 * updated/deleted in the normal flow. `signalKind` is a free-form string (the set
 * grows as later tickets wire real signals). `value` is the observed o_d in [0,1];
 * `weight` is its reliability weight w (fraud flags down-weight toward ~0.1 / 0).
 */
export interface QualityObservation {
  id: string;
  participantId: string;
  studyId: string | null;
  attemptId: string | null;
  completionId: string | null;
  dimension: QualityDimension;
  signalKind: string;
  value: number;
  weight: number;
  observedAt: Date;
  metadata: Record<string, unknown>;
}

/** The fields an append writes for a new observation (id/observedAt assigned). */
export interface AppendQualityObservationInput {
  participantId: string;
  studyId?: string | null;
  attemptId?: string | null;
  completionId?: string | null;
  dimension: QualityDimension;
  signalKind: string;
  value: number;
  weight: number;
  observedAt?: Date;
  metadata?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Targeting spec (§4 / §5 study_targeting_specs)
// ---------------------------------------------------------------------------

/**
 * A versioned study targeting spec — the study's demand over the quality vector.
 * The bodies are opaque jsonb so the matcher can evolve the shape without a
 * migration: `qualityWeights` (w_d per dimension), `minimums` (hard gates),
 * `quotas` (demographic cell targets), `explorationRate` (§4 explore fraction).
 * ONE versioned spec per study; `getLatestTargetingSpec` reads the highest version.
 */
export interface StudyTargetingSpec {
  id: string;
  studyId: string;
  specVersion: number;
  qualityWeights: Record<string, unknown>;
  minimums: Record<string, unknown>;
  quotas: Record<string, unknown>;
  explorationRate: number;
  createdAt: Date;
}

/** The fields an upsert writes for a targeting spec ((studyId, specVersion) key). */
export interface UpsertStudyTargetingSpecInput {
  studyId: string;
  specVersion: number;
  qualityWeights?: Record<string, unknown>;
  minimums?: Record<string, unknown>;
  quotas?: Record<string, unknown>;
  explorationRate?: number;
}

// ---------------------------------------------------------------------------
// Store seam (IO-injected; Drizzle-backed in @senu/db, faked in tests)
// ---------------------------------------------------------------------------

/**
 * The read/write seam for the quality system (issue #43). Later tickets (#44/#46)
 * consume this; this ticket only defines + implements it. NO live code path reads
 * or writes through it yet.
 */
export interface QualityStore {
  /** Read one (participant, dimension) profile; null if never observed. */
  getProfile(
    participantId: string,
    dimension: QualityDimension,
  ): Promise<QualityProfile | null>;
  /** All profiles (one per observed dimension) for a participant. */
  listProfiles(participantId: string): Promise<QualityProfile[]>;
  /**
   * Upsert a profile on the (participant_id, dimension) composite key — a second
   * write for the same pair UPDATES the posterior in place (idempotent on the key,
   * never a duplicate row).
   */
  upsertProfile(input: UpsertQualityProfileInput): Promise<QualityProfile>;
  /**
   * APPEND one observation (a plain insert — the log is append-only, never updated
   * or deleted in the normal flow). Returns the persisted row (with id/observedAt).
   */
  appendObservation(
    input: AppendQualityObservationInput,
  ): Promise<QualityObservation>;
  /**
   * IDEMPOTENT append (#46): insert one observation UNLESS a row already exists for
   * its `(completion_id, dimension)` key, in which case return `null` (a no-op).
   * This is the replay guard for the post-commit quality emission — a duplicate
   * webhook delivery for the same completion re-attempts the append and the unique
   * partial index (`WHERE completion_id IS NOT NULL`) makes it a no-op, so the pure
   * recompute fold never double-counts. ONLY meaningful for completion-derived
   * observations (`completionId` non-null); an onboarding seed (null completionId)
   * is unconstrained and should use `appendObservation` instead.
   */
  appendObservationIfNew(
    input: AppendQualityObservationInput,
  ): Promise<QualityObservation | null>;
  /** All observations for a (participant, dimension), the §5 explanation substrate. */
  listObservations(
    participantId: string,
    dimension: QualityDimension,
  ): Promise<QualityObservation[]>;
  /**
   * Run `fn` against a TRANSACTIONAL view of this store — all writes inside `fn`
   * COMMIT or ROLL BACK together (#46). The Drizzle impl opens a real Postgres
   * transaction and passes a store bound to the tx handle; the in-memory fake
   * (tests/dev) is single-threaded so it just runs `fn(this)`. Used by the
   * post-commit quality emission to make append + refold + upsert ATOMIC: if the
   * upsert throws, the append rolls back too, so a partial failure never orphans an
   * observation without its profile update.
   */
  transaction<T>(fn: (tx: QualityStore) => Promise<T>): Promise<T>;
  /**
   * Acquire a transaction-scoped SERIALIZATION lock for one (participant, dimension)
   * (#46). MUST be called inside `transaction`; the lock auto-releases at commit or
   * rollback. The Drizzle impl uses a Postgres `pg_advisory_xact_lock` keyed on a
   * stable hash of the (participant, dimension) pair, so two concurrent emits for the
   * SAME key serialize — each sees the prior's committed observation before it
   * refolds, preventing a last-writer-wins lost update. It does NOT require an
   * existing profile row (it keys on a hash, not a row), so it serializes the very
   * first observation for a pair too. The in-memory fake is a no-op (single-threaded).
   */
  lockProfile(
    participantId: string,
    dimension: QualityDimension,
  ): Promise<void>;
  /** The LATEST (highest spec_version) targeting spec for a study; null if none. */
  getLatestTargetingSpec(studyId: string): Promise<StudyTargetingSpec | null>;
  /**
   * Upsert a targeting spec on the (study_id, spec_version) composite key — a
   * re-write of an existing version UPDATES it in place; a new version inserts.
   */
  upsertTargetingSpec(
    input: UpsertStudyTargetingSpecInput,
  ): Promise<StudyTargetingSpec>;
}
