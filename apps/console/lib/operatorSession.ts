import "server-only";
import { cookies } from "next/headers";
import {
  OPERATOR_SESSION_COOKIE,
  type OperatorSessionClaims,
  signOperatorSession,
  verifyOperatorSession,
} from "@senu/core";
import { isProd, operatorSessionSecret } from "./env";

/**
 * App-edge operator session helpers (build #5) — sign/verify the operator
 * session and read/write the httpOnly cookie. The crypto lives in @senu/core
 * (jose, distinct `senu-operator` audience); this module owns the Next.js cookie
 * surface only. Mirrors the participant `lib/session.ts` pattern from the PWA.
 */

const MAX_AGE_S = 12 * 60 * 60;

export async function setOperatorSessionCookie(
  claims: OperatorSessionClaims,
): Promise<void> {
  const token = await signOperatorSession(claims, operatorSessionSecret());
  const store = await cookies();
  store.set(OPERATOR_SESSION_COOKIE, token, {
    httpOnly: true,
    secure: isProd(),
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_S,
  });
}

export async function clearOperatorSessionCookie(): Promise<void> {
  const store = await cookies();
  store.delete(OPERATOR_SESSION_COOKIE);
}

/** Read + verify the current operator session, or null if absent/invalid. */
export async function getOperatorSession(): Promise<OperatorSessionClaims | null> {
  const store = await cookies();
  const token = store.get(OPERATOR_SESSION_COOKIE)?.value;
  if (!token) return null;
  return verifyOperatorSession(token, operatorSessionSecret());
}
