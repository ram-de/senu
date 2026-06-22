import { SignJWT, jwtVerify, type JWTPayload } from "jose";

/**
 * Participant session — a signed, httpOnly cookie (ARCHITECTURE.md A2 note: the
 * session is custom because WhatsApp OTP is custom, not Supabase SMS). We sign a
 * compact JWT (HS256) with `jose` rather than Supabase-issued tokens.
 *
 * Session stages:
 *  - `verified` — the phone proved itself via OTP but is not yet a participant.
 *    The demographics screen runs in this stage; the phone is carried in the
 *    token so admission binds to the proven number, not a body field.
 *  - `admitted_pending_upi` (issue #42) — admitted past the capacity gate; the
 *    participant row exists but UPI isn't supplied yet. Carries `participantId`;
 *    the client resumes at the UPI step.
 *  - `waitlisted` (issue #42) — signed up over the cap; the participant row exists
 *    (demographics only, no UPI). Carries `participantId`; the client shows the
 *    waitlist screen.
 *  - `participant` — onboarding done (admitted + UPI supplied); carries the id.
 */

export type SessionStage =
  | "verified"
  | "admitted_pending_upi"
  | "waitlisted"
  | "participant";

const SESSION_STAGES: readonly SessionStage[] = [
  "verified",
  "admitted_pending_upi",
  "waitlisted",
  "participant",
];

export interface SenuSessionClaims {
  /** Session stage. */
  stage: SessionStage;
  /** The E.164 phone proven by OTP (all stages). */
  phone: string;
  /** Present once the participant row exists (every stage after `verified`). */
  participantId?: string;
}

const ISSUER = "senu";
const AUDIENCE = "senu-participant";
/** Sessions are short-lived; onboarding completes in minutes, app re-auths cheap. */
export const SESSION_TTL = "7d";

function key(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

/** Sign a participant session JWT. */
export async function signSession(
  claims: SenuSessionClaims,
  secret: string,
  ttl: string | number = SESSION_TTL,
): Promise<string> {
  const payload: JWTPayload = {
    stage: claims.stage,
    phone: claims.phone,
  };
  if (claims.participantId) payload.participantId = claims.participantId;

  return new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(key(secret));
}

/** Verify + decode a session JWT. Returns null on any failure (expired/bad sig). */
export async function verifySession(
  token: string,
  secret: string,
): Promise<SenuSessionClaims | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      issuer: ISSUER,
      audience: AUDIENCE,
    });
    const stage = payload.stage;
    const phone = payload.phone;
    if (
      typeof stage !== "string" ||
      !SESSION_STAGES.includes(stage as SessionStage) ||
      typeof phone !== "string"
    ) {
      return null;
    }
    const claims: SenuSessionClaims = { stage: stage as SessionStage, phone };
    if (typeof payload.participantId === "string") {
      claims.participantId = payload.participantId;
    }
    return claims;
  } catch {
    return null;
  }
}

/** The cookie name for the participant session (httpOnly, set at the app edge). */
export const SESSION_COOKIE = "senu_session";

// ---------------------------------------------------------------------------
// Operator session (build #5 — the internal admin console).
//
// The operator console (admin.senulabs.ai) is gated behind a SEPARATE signed
// session from the participant one. It uses the SAME jose/HS256 pattern but a
// DISTINCT audience (`senu-operator`), so a participant token can never satisfy
// the operator gate and vice versa even if the same secret were reused. The
// operator proves itself with a shared `OPERATOR_TOKEN`/password at /login; on
// success the app mints this JWT into an httpOnly cookie.
// ---------------------------------------------------------------------------

const OPERATOR_AUDIENCE = "senu-operator";
/** Operator sessions are short-lived; an operator re-auths cheaply. */
export const OPERATOR_SESSION_TTL = "12h";

export interface OperatorSessionClaims {
  /** A stable label for the operator (Phase 1: a single shared "operator"). */
  operator: string;
}

/** Sign an operator session JWT (HS256, audience `senu-operator`). */
export async function signOperatorSession(
  claims: OperatorSessionClaims,
  secret: string,
  ttl: string | number = OPERATOR_SESSION_TTL,
): Promise<string> {
  return new SignJWT({ operator: claims.operator })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISSUER)
    .setAudience(OPERATOR_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(key(secret));
}

/** Verify + decode an operator session JWT. Returns null on any failure. */
export async function verifyOperatorSession(
  token: string,
  secret: string,
): Promise<OperatorSessionClaims | null> {
  try {
    const { payload } = await jwtVerify(token, key(secret), {
      issuer: ISSUER,
      audience: OPERATOR_AUDIENCE,
    });
    const operator = payload.operator;
    if (typeof operator !== "string" || operator.length === 0) return null;
    return { operator };
  } catch {
    return null;
  }
}

/** The cookie name for the operator session (httpOnly, set at the console edge). */
export const OPERATOR_SESSION_COOKIE = "senu_operator";
