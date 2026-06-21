import "server-only";
import { cookies } from "next/headers";
import {
  SESSION_COOKIE,
  type SenuSessionClaims,
  signSession,
  verifySession,
} from "@senu/core";
import { isProd, sessionSecret } from "./env";

/**
 * App-edge session helpers — sign/verify the participant session and read/write
 * the httpOnly cookie. The crypto lives in @senu/core (jose); this module owns
 * the Next.js cookie surface only.
 */

const MAX_AGE_S = 7 * 24 * 60 * 60;

export async function setSessionCookie(claims: SenuSessionClaims): Promise<void> {
  const token = await signSession(claims, sessionSecret());
  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: isProd(),
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_S,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const store = await cookies();
  store.delete(SESSION_COOKIE);
}

/** Read + verify the current session, or null if absent/invalid/expired. */
export async function getSession(): Promise<SenuSessionClaims | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return verifySession(token, sessionSecret());
}
