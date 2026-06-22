import { encryptPii, hashPii } from "./crypto.js";
import { alertPhoneAad } from "./notificationService.js";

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
  /**
   * Opt-in to WhatsApp "new study available" alerts (build #8). SEPARATE from the
   * DPDP `consent` above and DEFAULT-OFF. Only when true (and 18+) is the verified
   * phone encrypted into `alertPhoneE164Enc` + the alert consent recorded. Absent
   * ⇒ false (no opt-in, no encryption).
   */
  whatsappAlertsOptIn?: boolean;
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
  /** WhatsApp alert opt-in (build #8). Default-off; coerced to a boolean here. */
  whatsappAlertsOptIn: boolean;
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
      // Default-off opt-in; an explicit true is the only way it's set.
      whatsappAlertsOptIn: input.whatsappAlertsOptIn === true,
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
  /**
   * WhatsApp alert opt-in (build #8). When opted in (and 18+) the API supplies an
   * `encryptAlertPhone(participantId)` closure + the alert consent version/time;
   * the store invokes the closure INSIDE the transaction (once the id exists, so
   * the AAD binds to that id) and writes `participants.alert_phone_e164_enc` + the
   * consent acceptedAt/version in the SAME transaction as the participant + DPDP
   * consent. `encryptAlertPhone` null ⇒ no opt-in (the column stays NULL).
   *
   * The closure (not the raw phone) crosses the store boundary: the plaintext
   * never reaches the store as a value, preserving the A7 "no raw PII to storage"
   * discipline — the store only ever sees the resulting AES-256-GCM envelope.
   */
  encryptAlertPhone: ((participantId: string) => string) | null;
  whatsappAlertsConsentVersion: string | null;
  whatsappAlertsAcceptedAt: Date | null;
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

/**
 * The outcome of a store-level `finalizeUpi` (issue #42). Distinct from the
 * service-level `FinalizeUpiResult`: this models the DB-boundary invariants the
 * store enforces under a `FOR UPDATE` row lock.
 *  - `finalized`        — UPI + consent written (the happy path).
 *  - `already_finalized` — the admitted participant already has a UPI; a
 *    re-submit is IDEMPOTENT (we don't re-write, don't throw a misleading
 *    conflict). The caller treats it as success.
 *  - `not_admitted`     — the participant is NOT admitted (e.g. waitlisted).
 *    Defense-in-depth: the store refuses to write UPI/consent for them.
 */
export type FinalizeUpiOutcome =
  | { outcome: "finalized" }
  | { outcome: "already_finalized" }
  | { outcome: "not_admitted" };

/**
 * Finalize-UPI input (issue #42). For an ALREADY-CREATED admitted participant
 * (the participant row was inserted at the admission step, before UPI), set the
 * UPI VPA hash + write the DPDP consent row in ONE transaction. Mirrors
 * `CreateConsentInput` minus the bits already fixed at admission. The store
 * throws `DuplicateParticipantError("vpa")` on a VPA clash (the nullable-unique
 * index) so the API returns a clean 409.
 */
export interface FinalizeUpiInput {
  participantId: string;
  upiVpaHash: string;
  version: string;
  dpdpAcceptedAt: Date;
  ip: string | null;
  eighteenPlus: boolean;
  /** See `CreateConsentInput.encryptAlertPhone` — same closure discipline. */
  encryptAlertPhone: ((participantId: string) => string) | null;
  whatsappAlertsConsentVersion: string | null;
  whatsappAlertsAcceptedAt: Date | null;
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
   * Finalize an ADMITTED participant's onboarding (issue #42): set their UPI VPA
   * hash + encrypted alert phone (if opted in) + write the DPDP consent row, all
   * in ONE transaction. The participant row already exists (created at the
   * admission step).
   *
   * The store locks the participant row `FOR UPDATE` and enforces the admitted
   * invariant AT THE DB BOUNDARY (defense-in-depth — the route already gates on
   * the session stage):
   *  - NOT admitted (e.g. waitlisted) → `{ outcome: "not_admitted" }`, no write.
   *  - already has a UPI → `{ outcome: "already_finalized" }`, IDEMPOTENT no-op
   *    (not a misleading conflict).
   *  - otherwise writes UPI + consent → `{ outcome: "finalized" }`.
   *
   * A genuine VPA (upi) clash with ANOTHER participant throws
   * `DuplicateParticipantError("vpa")`; a duplicate CONSENT row (the one-per-
   * participant unique index) is distinguished and never mis-reported as a VPA
   * conflict.
   */
  finalizeUpi(input: FinalizeUpiInput): Promise<FinalizeUpiOutcome>;
  /**
   * Look up an existing participant by their salted phone hash — the returning
   * sign-in read. Returns the participant id if a row exists for this phone, or
   * null for a first-time phone. Used by `/api/otp/verify` to decide whether a
   * freshly-OTP-verified phone is a RETURNING user (mint a full `participant`
   * session, skip onboarding) or NEW (stay `verified`, route to onboarding).
   */
  getParticipantIdByPhoneHash(phoneHash: string): Promise<string | null>;
  /**
   * WITHDRAW WhatsApp alert consent (build #8), atomically: NULL the participant's
   * `alert_phone_e164_enc`, set `consents.whatsapp_alerts_withdrawn_at` + clear
   * `whatsapp_alerts_accepted_at`, and mark any still-`pending` notifications for
   * this participant `cancelled`. Idempotent — a re-withdraw is a clean no-op.
   * Returns the count of pending notifications cancelled (for observability).
   */
  withdrawWhatsappAlerts(input: {
    participantId: string;
    withdrawnAt: Date;
  }): Promise<{ cancelledPending: number }>;
}

/** The DPDP consent copy version this build records (bump when copy changes). */
export const DPDP_CONSENT_VERSION = "dpdp-2023-v1";

/** The WhatsApp-alert purpose-notice / consent copy version (build #8). Bump when
 * the alert opt-in copy changes; pins which version a participant agreed to. */
export const WHATSAPP_ALERTS_CONSENT_VERSION = "wa-alerts-2023-v1";

export interface OnboardDeps {
  store: OnboardStore;
  /** Salt for hashing phone + VPA (A7). */
  piiSalt: string;
  /**
   * The 32-byte AES-256 PII encryption key (build #8). REQUIRED only when a
   * submission opts into WhatsApp alerts (the verified phone is encrypted into
   * `alert_phone_e164_enc`). When absent and the user opts in, we throw rather
   * than silently drop the opt-in.
   */
  piiEncKey?: Buffer;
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
 *
 * BUILD #8 — WhatsApp alert opt-in. When the submission opted in (and is 18+, the
 * hard gate already enforced above), we encrypt the verified E.164 into
 * `alert_phone_e164_enc` (AAD bound to the participant id) and record the alert
 * consent — all in the SAME transaction as the participant + DPDP consent. The
 * encryption is deferred into a closure the store runs once the id exists, so the
 * AAD can bind to it. If not opted in (or under 18 — but under-18 never reaches
 * here), the encrypted column stays NULL and the alert consent fields stay null.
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

  // Alert opt-in (build #8): only when explicitly opted in. 18+ is already a hard
  // gate above (under-18 submissions reject before reaching here), so opting in
  // implies 18+. Build a closure that encrypts the verified phone bound to the
  // participant id; the store runs it inside the create transaction.
  const optedIn = validated.value.whatsappAlertsOptIn;
  let encryptAlertPhone: ((participantId: string) => string) | null = null;
  if (optedIn) {
    if (!deps.piiEncKey) {
      throw new Error(
        "onboardParticipant: WhatsApp alert opt-in requires a piiEncKey",
      );
    }
    const key = deps.piiEncKey;
    const phoneE164 = input.phoneE164;
    encryptAlertPhone = (participantId: string) =>
      encryptPii(phoneE164, key, alertPhoneAad(participantId));
  }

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
        encryptAlertPhone,
        whatsappAlertsConsentVersion: optedIn
          ? WHATSAPP_ALERTS_CONSENT_VERSION
          : null,
        whatsappAlertsAcceptedAt: optedIn ? now : null,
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

// --- Finalize UPI (issue #42 — admitted participant supplies UPI) --------

/** The UPI-step submission for an admitted participant (no demographics — those
 * were collected + persisted at the admission step). */
export interface FinalizeUpiSubmission {
  upiVpa: string;
  consent: boolean;
  eighteenPlus: boolean;
  whatsappAlertsOptIn?: boolean;
  lang?: Lang;
}

export type FinalizeUpiResult =
  | { ok: true }
  | { ok: false; errors: ValidationError[] }
  | { ok: false; conflict: "vpa" }
  // The session-gated route shouldn't reach this, but the store enforces the
  // admitted invariant at the DB boundary; surface it distinctly if it ever does.
  | { ok: false; reason: "not_admitted" };

/**
 * Finalize an admitted participant's onboarding (issue #42): validate the UPI +
 * consent, hash the VPA, encrypt the verified phone if opted into alerts, and
 * write it onto the EXISTING participant row + a DPDP consent row in one
 * transaction. The participant was already created at the admission step; only an
 * `admitted` participant calls this (a waitlisted one has no UPI step). The
 * verified `phoneE164` comes from the session, never the body.
 */
export async function finalizeUpi(
  input: {
    participantId: string;
    phoneE164: string;
    submission: FinalizeUpiSubmission;
    ip: string | null;
  },
  deps: OnboardDeps,
): Promise<FinalizeUpiResult> {
  const errors: ValidationError[] = [];
  const upiVpa = normalizeVpa(input.submission.upiVpa ?? "");
  if (!isValidVpa(upiVpa)) errors.push("invalid_vpa");
  // 18+ is the same hard gate as onboarding (§9); consent is required.
  if (!input.submission.eighteenPlus) errors.push("under_18");
  if (!input.submission.consent) errors.push("consent_required");
  if (errors.length > 0) return { ok: false, errors };

  const now = deps.now?.() ?? new Date();
  const upiVpaHash = hashPii(upiVpa, deps.piiSalt);

  // Alert opt-in (build #8 parity): only when explicitly opted in. 18+ is the
  // hard gate above, so opting in implies 18+. The closure encrypts the verified
  // phone bound to the participant id; the store runs it inside its transaction.
  const optedIn = input.submission.whatsappAlertsOptIn === true;
  let encryptAlertPhone: ((participantId: string) => string) | null = null;
  if (optedIn) {
    if (!deps.piiEncKey) {
      throw new Error("finalizeUpi: WhatsApp alert opt-in requires a piiEncKey");
    }
    const key = deps.piiEncKey;
    const phoneE164 = input.phoneE164;
    encryptAlertPhone = (participantId: string) =>
      encryptPii(phoneE164, key, alertPhoneAad(participantId));
  }

  try {
    const result = await deps.store.finalizeUpi({
      participantId: input.participantId,
      upiVpaHash,
      version: DPDP_CONSENT_VERSION,
      dpdpAcceptedAt: now,
      ip: input.ip,
      eighteenPlus: true, // validated above
      encryptAlertPhone,
      whatsappAlertsConsentVersion: optedIn
        ? WHATSAPP_ALERTS_CONSENT_VERSION
        : null,
      whatsappAlertsAcceptedAt: optedIn ? now : null,
    });
    // `finalized` and `already_finalized` are both success (the latter is an
    // idempotent re-submit). `not_admitted` is the DB-boundary refusal.
    if (result.outcome === "not_admitted") {
      return { ok: false, reason: "not_admitted" };
    }
    return { ok: true };
  } catch (err) {
    if (err instanceof DuplicateParticipantError) {
      return { ok: false, conflict: "vpa" };
    }
    throw err;
  }
}

/**
 * WITHDRAW WhatsApp alert consent (build #8). Pure over the injected store: NULLs
 * the encrypted phone, sets the withdrawal timestamp + clears acceptedAt, and
 * cancels any still-pending alerts — atomically in the store. At least as easy as
 * opt-in (a single call, no re-validation). Idempotent.
 */
export async function withdrawWhatsappAlerts(
  participantId: string,
  deps: { store: OnboardStore; now?: () => Date },
): Promise<{ cancelledPending: number }> {
  const now = deps.now?.() ?? new Date();
  return deps.store.withdrawWhatsappAlerts({ participantId, withdrawnAt: now });
}
