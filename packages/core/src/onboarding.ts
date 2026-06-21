import { hashPii } from "./crypto.js";

/**
 * Participant onboarding domain logic (DESIGN.md §8, ARCHITECTURE.md A7). Pure:
 * validation + the onboard service touch storage only through `OnboardStore`.
 *
 * Two non-negotiables enforced here, server-side, regardless of any client gate:
 *  1. 18+ — a hard gate (DESIGN.md §9 refuse list; the checkbox is not enough).
 *  2. PII is hashed before it touches the DB — raw phone/VPA NEVER persisted (A7).
 */

export type CollegeType = "engineering" | "arts" | "other";
export const COLLEGE_TYPES: readonly CollegeType[] = [
  "engineering",
  "arts",
  "other",
];

export type Lang = "en" | "ta";

/** Lowest/highest plausible undergrad year (1st–6th, covers 5-yr integrated). */
const YEAR_MIN = 1;
const YEAR_MAX = 6;

/** Cap on free-text fields (college/city) — DB columns are unbounded `text`, so
 * bound user-controlled storage here (codex P2). Generous for long college names. */
const MAX_TEXT_LEN = 120;

// --- Phone (India +91) ---------------------------------------------------

/**
 * Normalize an Indian mobile number to E.164 (+91XXXXXXXXXX). Accepts a bare
 * 10-digit number, a 0-prefixed, or an already +91/91-prefixed form; strips
 * spaces/dashes. Indian mobiles are 10 digits starting 6–9.
 */
export function normalizeIndianPhone(input: string): string | null {
  const digits = input.replace(/[\s-]/g, "");
  let local = digits;
  if (local.startsWith("+91")) local = local.slice(3);
  else if (local.startsWith("91") && local.length === 12) local = local.slice(2);
  else if (local.startsWith("0")) local = local.slice(1);
  if (!/^[6-9]\d{9}$/.test(local)) return null;
  return `+91${local}`;
}

export function isValidIndianPhone(input: string): boolean {
  return normalizeIndianPhone(input) !== null;
}

// --- UPI VPA -------------------------------------------------------------

/**
 * UPI VPA format: `name@bank` (DESIGN.md §6 / step-5). The handle is letters,
 * digits, dot, hyphen, underscore; the PSP handle is alphanumeric. We validate
 * shape only — bank-side existence is verified by the payout rail, not here.
 */
const VPA_RE = /^[a-z0-9.\-_]{2,256}@[a-z][a-z0-9.\-_]{1,63}$/i;

export function isValidVpa(input: string): boolean {
  return VPA_RE.test(input.trim());
}

export function normalizeVpa(input: string): string {
  return input.trim().toLowerCase();
}

// --- Onboarding submission ----------------------------------------------

export interface OnboardSubmission {
  college: string;
  collegeType: string;
  year: number;
  city: string;
  upiVpa: string;
  /** DPDP consent checkbox (combined "18+ and consent" copy from the mock). */
  consent: boolean;
  /** The 18+ assertion. Hard server-side gate (DESIGN.md §9). */
  eighteenPlus: boolean;
  lang?: Lang;
}

export type ValidationError =
  | "college_required"
  | "college_too_long"
  | "invalid_college_type"
  | "invalid_year"
  | "city_required"
  | "city_too_long"
  | "invalid_vpa"
  | "consent_required"
  | "under_18";

export type OnboardValidation =
  | { ok: true; value: NormalizedOnboard }
  | { ok: false; errors: ValidationError[] };

export interface NormalizedOnboard {
  college: string;
  collegeType: CollegeType;
  year: number;
  city: string;
  upiVpa: string;
  lang: Lang;
}

/** Validate + normalize a raw onboarding submission. Collects ALL errors. */
export function validateOnboard(input: OnboardSubmission): OnboardValidation {
  const errors: ValidationError[] = [];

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

  const upiVpa = normalizeVpa(input.upiVpa ?? "");
  if (!isValidVpa(upiVpa)) errors.push("invalid_vpa");

  // 18+ is a hard gate; missing/false consent OR not-18 both reject (§9).
  if (!input.eighteenPlus) errors.push("under_18");
  if (!input.consent) errors.push("consent_required");

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      college,
      collegeType: input.collegeType as CollegeType,
      year: input.year,
      city,
      upiVpa,
      lang: input.lang === "ta" ? "ta" : "en",
    },
  };
}

// --- Onboard service (IO-injected) --------------------------------------

export interface CreateParticipantInput {
  phoneHash: string;
  upiVpaHash: string;
  college: string;
  collegeType: CollegeType;
  year: number;
  city: string;
  lang: Lang;
}

export interface CreateConsentInput {
  participantId: string;
  version: string;
  dpdpAcceptedAt: Date;
  ip: string | null;
  eighteenPlus: boolean;
}

/**
 * Raised when a participant or VPA already exists (phone_hash / upi_vpa_hash are
 * unique, DESIGN §7.4 / #8). The store translates a unique violation into this so
 * the API can return a clean 409 instead of a 500.
 */
export class DuplicateParticipantError extends Error {
  constructor(public readonly field: "phone" | "vpa") {
    super(`participant already exists for ${field}`);
    this.name = "DuplicateParticipantError";
  }
}

export interface OnboardStore {
  /**
   * Create the participant + consent rows in ONE transaction. Returns the new
   * participant id. Throws `DuplicateParticipantError` on a unique clash.
   */
  createParticipantWithConsent(
    participant: CreateParticipantInput,
    consent: Omit<CreateConsentInput, "participantId">,
  ): Promise<{ participantId: string }>;
  /**
   * Look up an existing participant by their salted phone hash — the returning
   * sign-in read. Returns the participant id if a row exists for this phone, or
   * null for a first-time phone. Used by `/api/otp/verify` to decide whether a
   * freshly-OTP-verified phone is a RETURNING user (mint a full `participant`
   * session, skip onboarding) or NEW (stay `verified`, route to onboarding).
   */
  getParticipantIdByPhoneHash(phoneHash: string): Promise<string | null>;
}

/** The DPDP consent copy version this build records (bump when copy changes). */
export const DPDP_CONSENT_VERSION = "dpdp-2023-v1";

export interface OnboardDeps {
  store: OnboardStore;
  /** Salt for hashing phone + VPA (A7). */
  piiSalt: string;
  now?: () => Date;
}

export type OnboardResult =
  | { ok: true; participantId: string }
  | { ok: false; errors: ValidationError[] }
  | { ok: false; conflict: "phone" | "vpa" };

/**
 * Returning-signin lookup (PART A). Given a phone proven by OTP, hash it the same
 * way onboarding does (salted SHA-256, A7) and check whether a participant already
 * exists for it. Returns the participant id (returning user) or null (new user).
 * Pure over the injected store + salt — the route turns this into a session stage.
 */
export async function findReturningParticipant(
  phoneE164: string,
  deps: { store: OnboardStore; piiSalt: string },
): Promise<string | null> {
  const phoneHash = hashPii(phoneE164, deps.piiSalt);
  return deps.store.getParticipantIdByPhoneHash(phoneHash);
}

/**
 * The full onboard flow: validate → hash PII → persist participant + consent.
 * `phoneE164` comes from the verified session (not the request body) so a caller
 * can't onboard a phone they didn't prove they own. Raw phone/VPA are hashed here
 * and the plaintext never reaches the store.
 */
export async function onboardParticipant(
  input: { phoneE164: string; submission: OnboardSubmission; ip: string | null },
  deps: OnboardDeps,
): Promise<OnboardResult> {
  const validated = validateOnboard(input.submission);
  if (!validated.ok) return { ok: false, errors: validated.errors };

  const now = deps.now?.() ?? new Date();
  const phoneHash = hashPii(input.phoneE164, deps.piiSalt);
  const upiVpaHash = hashPii(validated.value.upiVpa, deps.piiSalt);

  try {
    const { participantId } = await deps.store.createParticipantWithConsent(
      {
        phoneHash,
        upiVpaHash,
        college: validated.value.college,
        collegeType: validated.value.collegeType,
        year: validated.value.year,
        city: validated.value.city,
        lang: validated.value.lang,
      },
      {
        version: DPDP_CONSENT_VERSION,
        dpdpAcceptedAt: now,
        ip: input.ip,
        eighteenPlus: true, // validated above; under-18 already rejected
      },
    );
    return { ok: true, participantId };
  } catch (err) {
    if (err instanceof DuplicateParticipantError) {
      return { ok: false, conflict: err.field };
    }
    throw err;
  }
}
