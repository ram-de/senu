import { createHash, randomBytes } from "node:crypto";

/**
 * One-time attempt tokens (ARCHITECTURE.md A1 / DESIGN §8.1). A token is bound to
 * (participant · study · attempt) and carries an expiry. The opaque string is the
 * value launched into the task URL as `?participant_id=TOKEN`; it is the
 * idempotency key for the eventual payout (A6).
 */

export const DEFAULT_TOKEN_TTL_MS = 1000 * 60 * 60 * 2; // 2 hours

export interface IssueTokenInput {
  participantId: string;
  studyId: string;
  attemptId: string;
  /** TTL in ms; defaults to 2h. */
  ttlMs?: number;
  /** Injected clock for testability. */
  now?: () => Date;
  /** Injected randomness for testability. */
  randomToken?: () => string;
}

export interface IssuedToken {
  token: string;
  participantId: string;
  studyId: string;
  attemptId: string;
  issuedAt: Date;
  expiresAt: Date;
}

function defaultRandomToken(): string {
  return randomBytes(24).toString("base64url");
}

/**
 * Issue a one-time token. The opaque token embeds nothing secret — binding to
 * (participant·study·attempt) is enforced server-side by the attempts row the
 * token keys, not by the string. We prefix a short binding fingerprint purely so
 * a leaked token is obviously scoped during debugging; trust never rests on it.
 */
export function issueAttemptToken(input: IssueTokenInput): IssuedToken {
  const now = input.now ?? (() => new Date());
  const random = input.randomToken ?? defaultRandomToken;
  const ttlMs = input.ttlMs ?? DEFAULT_TOKEN_TTL_MS;

  const issuedAt = now();
  const expiresAt = new Date(issuedAt.getTime() + ttlMs);

  const binding = createHash("sha256")
    .update(`${input.participantId}:${input.studyId}:${input.attemptId}`)
    .digest("base64url")
    .slice(0, 10);

  const token = `senu_${binding}_${random()}`;

  return {
    token,
    participantId: input.participantId,
    studyId: input.studyId,
    attemptId: input.attemptId,
    issuedAt,
    expiresAt,
  };
}

/** Is `token`'s attempt expired relative to `now`? */
export function isExpired(expiresAt: Date, now: Date = new Date()): boolean {
  return now.getTime() >= expiresAt.getTime();
}
