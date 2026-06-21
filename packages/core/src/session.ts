import { SignJWT, jwtVerify, type JWTPayload } from "jose";

/**
 * Participant session — a signed, httpOnly cookie (ARCHITECTURE.md A2 note: the
 * session is custom because WhatsApp OTP is custom, not Supabase SMS). We sign a
 * compact JWT (HS256) with `jose` rather than Supabase-issued tokens.
 *
 * Two session stages:
 *  - `verified` — the phone proved itself via OTP but is not yet a participant.
 *    The onboarding screens (college/UPI/consent) run in this stage; the phone is
 *    carried in the token so onboard binds to the proven number, not a body field.
 *  - `participant` — onboarding done; carries the participant id.
 */

export type SessionStage = "verified" | "participant";

export interface SenuSessionClaims {
  /** Session stage. */
  stage: SessionStage;
  /** The E.164 phone proven by OTP (both stages). */
  phone: string;
  /** Present once onboarded. */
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
      (stage !== "verified" && stage !== "participant") ||
      typeof phone !== "string"
    ) {
      return null;
    }
    const claims: SenuSessionClaims = { stage, phone };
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
