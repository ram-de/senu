import { hashPii } from "./crypto.js";
import {
  type CollegeType,
  COLLEGE_TYPES,
  type Lang,
} from "./onboarding.js";

/**
 * Participant ADMISSION domain logic (issue #42 — waitlist + admission cap).
 *
 * This governs ONBOARDING ADMISSION ONLY. It decides, at signup (after the
 * college/demographics step, BEFORE the UPI step), whether a participant is
 * `admitted` (continue to UPI as today) or `waitlisted` (defer UPI; show the
 * waitlist screen). It NEVER touches payment — `verifyCompletion` remains the
 * sole payment authority.
 *
 * The admit-vs-waitlist decision is split into:
 *  1. a PURE function `decideAdmission` (admittedCount, cap, autoAdmit → status)
 *     — exhaustively unit-tested, no IO; and
 *  2. a service `admitParticipant` that performs it ATOMICALLY via an injected
 *     `AdmissionStore`, which reads the live cap + admitted-count and persists
 *     the decision inside ONE transaction (the store mirrors startTask.ts's
 *     `FOR UPDATE` budget-cap idiom), so concurrent signups can never push the
 *     admitted-count past the cap.
 */

export type AdmissionStatus = "admitted" | "waitlisted";

// ---------------------------------------------------------------------------
// Pure decision
// ---------------------------------------------------------------------------

export interface AdmissionConfig {
  /** The live admission cap (max admitted participants). Default 200 (settings). */
  cap: number;
  /** Auto-admit toggle. OFF = concierge (enforce cap); ON = scale (admit all). */
  autoAdmit: boolean;
}

/**
 * The PURE admit-vs-waitlist decision. Given the CURRENT admitted-count and the
 * operator config, decide the new signup's status:
 *
 *  - autoAdmit ON  → always `admitted` (scale mode; the cap is NOT enforced).
 *  - autoAdmit OFF → `admitted` while admittedCount < cap, else `waitlisted`
 *    (concierge mode; the cap is enforced strictly).
 *
 * Pure + total: the same inputs always yield the same status, with no IO. The
 * atomic service feeds it the count read under the row lock so the decision the
 * service persists is race-safe.
 */
export function decideAdmission(
  admittedCount: number,
  config: AdmissionConfig,
): AdmissionStatus {
  if (config.autoAdmit) return "admitted";
  return admittedCount < config.cap ? "admitted" : "waitlisted";
}

// ---------------------------------------------------------------------------
// Demographics (the admission-step submission — NO UPI yet)
// ---------------------------------------------------------------------------

/** Cap on free-text fields (college/city), mirroring onboarding's bound. */
const MAX_TEXT_LEN = 120;
const YEAR_MIN = 1;
const YEAR_MAX = 6;

/**
 * The demographics submission collected BEFORE the capacity gate. This is the
 * onboarding submission minus the UPI/consent fields — a waitlisted participant
 * never supplies UPI, so we admit on demographics alone and defer UPI to the
 * admitted UPI step (`finalizeUpi`).
 */
export interface DemographicsSubmission {
  college: string;
  collegeType: string;
  year: number;
  city: string;
  lang?: Lang;
}

export type DemographicsError =
  | "college_required"
  | "college_too_long"
  | "invalid_college_type"
  | "invalid_year"
  | "city_required"
  | "city_too_long";

export interface NormalizedDemographics {
  college: string;
  collegeType: CollegeType;
  year: number;
  city: string;
  lang: Lang;
}

export type DemographicsValidation =
  | { ok: true; value: NormalizedDemographics }
  | { ok: false; errors: DemographicsError[] };

/** Validate + normalize the pre-cap demographics submission. Collects ALL errors. */
export function validateDemographics(
  input: DemographicsSubmission,
): DemographicsValidation {
  const errors: DemographicsError[] = [];

  const college = (input.college ?? "").trim();
  if (!college) errors.push("college_required");
  else if (college.length > MAX_TEXT_LEN) errors.push("college_too_long");

  if (!COLLEGE_TYPES.includes(input.collegeType as CollegeType)) {
    errors.push("invalid_college_type");
  }

  if (
    !Number.isInteger(input.year) ||
    input.year < YEAR_MIN ||
    input.year > YEAR_MAX
  ) {
    errors.push("invalid_year");
  }

  const city = (input.city ?? "").trim();
  if (!city) errors.push("city_required");
  else if (city.length > MAX_TEXT_LEN) errors.push("city_too_long");

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      college,
      collegeType: input.collegeType as CollegeType,
      year: input.year,
      city,
      lang: input.lang === "ta" ? "ta" : "en",
    },
  };
}

// ---------------------------------------------------------------------------
// Admission store seam (IO-injected; Drizzle-backed in @senu/db, faked in tests)
// ---------------------------------------------------------------------------

/** What an existing participant row carries for the admission flow (resume). */
export interface ExistingAdmission {
  participantId: string;
  status: AdmissionStatus;
  /** True once the participant has supplied a UPI VPA (finished onboarding). */
  hasUpi: boolean;
  /** The participant's 1-based waitlist position (FIFO), or null when admitted. */
  waitlistPosition: number | null;
}

export interface CreateAdmittedInput {
  phoneHash: string;
  college: string;
  collegeType: CollegeType;
  year: number;
  city: string;
  lang: Lang;
}

export interface AdmissionDecisionResult {
  participantId: string;
  status: AdmissionStatus;
  /** 1-based FIFO waitlist position when `waitlisted`; null when `admitted`. */
  waitlistPosition: number | null;
}

export interface AdmissionStore {
  /**
   * The live operator config (cap + auto-admit). Reads the single app_settings
   * row, applying defaults (cap 200, autoAdmit false) when the row is absent.
   */
  getAdmissionConfig(): Promise<AdmissionConfig>;
  /**
   * Look up an existing participant by phone hash (dedup / resume). Returns the
   * row's admission status, whether they have a UPI yet, and — when waitlisted —
   * their current FIFO position. Null for a first-time phone.
   */
  getAdmissionByPhoneHash(phoneHash: string): Promise<ExistingAdmission | null>;
  /**
   * ATOMICALLY decide admit-vs-waitlist + persist the new participant in ONE
   * transaction. The store locks the settings row `FOR UPDATE`, reads the live
   * cap + auto-admit AND the current admitted-count under that lock, calls
   * `decideAdmission`, and inserts the participant with the resulting status (and
   * `admittedAt = now` when admitted) — so two concurrent over-cap signups can
   * never both be admitted past the cap (mirrors startTask.ts's budget cap). When
   * `waitlisted`, it also returns the new row's 1-based FIFO position.
   *
   * NO UPI is collected here — a waitlisted participant defers it; an admitted one
   * supplies it at the subsequent UPI step (`finalizeUpi`).
   */
  createWithAdmissionDecision(
    input: CreateAdmittedInput,
    now: Date,
  ): Promise<AdmissionDecisionResult>;
}

export interface AdmitDeps {
  store: AdmissionStore;
  /** Salt for hashing the phone (A7 — raw phone never persisted). */
  piiSalt: string;
  now?: () => Date;
}

export type AdmitResult =
  | { ok: true; result: AdmissionDecisionResult; resumed: boolean }
  | { ok: false; errors: DemographicsError[] };

/**
 * The admission step: validate demographics → hash the verified phone → resume a
 * returning participant (dedup by phoneHash) OR atomically decide + persist a new
 * one. `phoneE164` comes from the verified session, never the body.
 *
 * RESUME (returning, by phone hash):
 *  - already has a row → return its CURRENT status/position WITHOUT writing again
 *    (a returning waitlisted user sees their waitlist screen; a returning
 *    admitted-but-no-UPI user resumes at UPI; both are `resumed: true`).
 *
 * NEW phone → `createWithAdmissionDecision` runs the atomic gate.
 */
export async function admitParticipant(
  input: { phoneE164: string; demographics: DemographicsSubmission },
  deps: AdmitDeps,
): Promise<AdmitResult> {
  const validated = validateDemographics(input.demographics);
  if (!validated.ok) return { ok: false, errors: validated.errors };

  const now = deps.now?.() ?? new Date();
  const phoneHash = hashPii(input.phoneE164, deps.piiSalt);

  // Dedup / resume: a returning phone keeps its existing admission decision —
  // we never re-roll the gate for an already-known participant (idempotent).
  const existing = await deps.store.getAdmissionByPhoneHash(phoneHash);
  if (existing) {
    return {
      ok: true,
      resumed: true,
      result: {
        participantId: existing.participantId,
        status: existing.status,
        waitlistPosition: existing.waitlistPosition,
      },
    };
  }

  const result = await deps.store.createWithAdmissionDecision(
    {
      phoneHash,
      college: validated.value.college,
      collegeType: validated.value.collegeType,
      year: validated.value.year,
      city: validated.value.city,
      lang: validated.value.lang,
    },
    now,
  );
  return { ok: true, result, resumed: false };
}
