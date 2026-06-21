import { z } from "zod";
import { checksumPayload, verifySignature } from "./crypto.js";
import { isExpired } from "./tokens.js";
import type { FraudKind, VerifyCompletionDeps } from "./repos.js";

/**
 * Server-side completion verification (ARCHITECTURE.md A1, DESIGN §8.1).
 *
 * This is the ONLY authority that can authorize a payout or write a completion
 * row. A spoofed redirect/postMessage never reaches here — only the S2S HMAC
 * webhook does. Pure logic: every read is via the injected `deps`. Returns
 * `{ok:false, reason}` on the FIRST failed check; `{ok:true, normalized}` on
 * success. When a check should also raise a fraud flag, it reports the `flag`
 * so the caller (completionService) persists it.
 */

// The S2S body the task backend POSTs (A1). `attempt_id` is informational; the
// `token` is the source of truth and is what we look the attempt up by.
export const completionBodySchema = z.object({
  attempt_id: z.string().min(1),
  token: z.string().min(1),
  arm: z.string().min(1).nullable().optional(),
  attention: z.boolean(),
  duration_s: z.number().int().nonnegative(),
  payload_checksum: z.string().min(1),
  payload: z.unknown(),
  nonce: z.string().min(1),
  // Optional fraud-signal inputs gathered at the runner (#8 / §8.1).
  device_fingerprint: z.string().min(1).nullable().optional(),
});

export type CompletionBody = z.infer<typeof completionBodySchema>;

export interface VerifyCompletionInput {
  /** The raw request body bytes/string as received (used for parsing + audit). */
  rawBody: string;
  /** The HMAC signature from the request header. */
  signature: string;
  /** Injected clock for testability. */
  now?: () => Date;
}

export type VerifyReason =
  | "malformed_body"
  | "bad_signature"
  | "unknown_token"
  | "token_used"
  | "token_expired"
  | "attempt_not_issued"
  | "too_fast"
  | "attention_fail"
  | "duplicate_completion"
  | "device_dup"
  | "phone_dup"
  | "vpa_dup"
  | "missing_payload"
  | "checksum_mismatch"
  | "arm_invalid";

export interface VerifyFailure {
  ok: false;
  reason: VerifyReason;
  /** Optional fraud flag the caller should persist for this attempt. */
  flag?: { attemptId: string; kind: FraudKind };
}

export interface NormalizedCompletion {
  attemptId: string;
  participantId: string;
  studyId: string;
  token: string;
  arm: string | null;
  durationS: number;
  attentionPass: boolean;
  payloadChecksum: string;
  rawPayload: unknown;
  /** Device fingerprint from the runner, denormalized onto the completion row
   * so `isDeviceSeen` can join on it (P0-2/P1-4). Null when not supplied. */
  deviceFingerprint: string | null;
  /**
   * BORDERLINE-quality signal for the effort-bonus gate (build #7). A completion
   * reaching this point has already PASSED every HARD gate (attention, duration
   * floor, dedup, dup-device/phone/vpa) — those REJECT and never produce a row.
   * `borderline` marks a completion that passed the hard gates but carries a
   * softer doubt, so its bonus is WITHHELD for operator review while the base
   * still pays.
   *
   * TODO(#zscore): the design mock gates this on a response-time z-score, which
   * does not exist in the data model today (no per-study response-time
   * distribution is captured). Until that signal lands, there is no soft
   * borderline signal at verify time, so this is always `false` — every clean
   * completion auto-releases its bonus, and the WITHHELD path is reached via the
   * operator `Re-flag` action (which holds an already-released bonus). Do NOT
   * invent a threshold here; wire the z-score when the distribution is captured.
   */
  borderline: boolean;
  /** The study's BASE payout in paise (build #7), when the study carries it —
   * the per-study source of truth for the completion's base amount. */
  basePaise?: bigint;
  /** The study's EFFORT-BONUS in paise (build #7), when the study carries it. */
  bonusPaise?: bigint;
}

export interface VerifySuccess {
  ok: true;
  normalized: NormalizedCompletion;
}

export type VerifyResult = VerifyFailure | VerifySuccess;

export async function verifyCompletion(
  input: VerifyCompletionInput,
  deps: VerifyCompletionDeps,
): Promise<VerifyResult> {
  const now = (input.now ?? (() => new Date()))();

  // Parse the body first so we can reference its fields. A malformed body can
  // never have a valid signature over a known shape, so this is a safe gate.
  let body: CompletionBody;
  try {
    const json: unknown = JSON.parse(input.rawBody);
    body = completionBodySchema.parse(json);
  } catch {
    return { ok: false, reason: "malformed_body" };
  }

  // We need the study secret to check the signature; resolve it via the attempt.
  const attempt = await deps.getAttemptByToken(body.token);

  // (2a) token must exist — checked before signature so we can fetch the secret.
  if (!attempt) {
    return { ok: false, reason: "unknown_token" };
  }
  const study = await deps.getStudyById(attempt.studyId);
  if (!study) {
    // Treat a dangling study reference as an unknown token rather than 500.
    return { ok: false, reason: "unknown_token" };
  }

  // (1) HMAC over the CANONICAL payload must match the signature header.
  if (!verifySignature(study.hmacSecret, body, input.signature)) {
    return { ok: false, reason: "bad_signature" };
  }

  // (2b) token unused + attempt still issued.
  if (attempt.status === "completed") {
    return { ok: false, reason: "token_used" };
  }
  if (attempt.status !== "issued") {
    return { ok: false, reason: "attempt_not_issued" };
  }

  // (2c) not expired.
  if (isExpired(attempt.expiresAt, now)) {
    return { ok: false, reason: "token_expired" };
  }

  // (3) duration floor.
  if (body.duration_s < study.minTimeS) {
    return {
      ok: false,
      reason: "too_fast",
      flag: { attemptId: attempt.id, kind: "too_fast" },
    };
  }

  // Attention check (part of quality gating, §8.1 / #8).
  if (!body.attention) {
    return {
      ok: false,
      reason: "attention_fail",
      flag: { attemptId: attempt.id, kind: "attention_fail" },
    };
  }

  // Arm validation for experiments (DESIGN §7.3): the declared arm must be in
  // the allowed set. Data-collection studies have no arm.
  let arm: string | null = null;
  if (study.mode === "experiment") {
    const declared = body.arm ?? attempt.arm ?? null;
    if (declared === null || !(study.armValues ?? []).includes(declared)) {
      return { ok: false, reason: "arm_invalid" };
    }
    arm = declared;
  }

  // (4) one-per-task: no existing completion for this attempt, and none for this
  // (participant, study) pair.
  const existingForAttempt = await deps.getCompletionByAttemptId(attempt.id);
  if (existingForAttempt) {
    return { ok: false, reason: "duplicate_completion" };
  }
  const dupParticipantStudy = await deps.hasCompletionForParticipantStudy(
    attempt.participantId,
    attempt.studyId,
  );
  if (dupParticipantStudy) {
    return { ok: false, reason: "duplicate_completion" };
  }

  // (5) device / phone / VPA uniqueness via injected lookups.
  const hashes = await deps.getParticipantHashes(attempt.participantId);
  if (body.device_fingerprint) {
    const seen = await deps.isDeviceSeen(
      body.device_fingerprint,
      attempt.studyId,
    );
    if (seen) {
      return {
        ok: false,
        reason: "device_dup",
        flag: { attemptId: attempt.id, kind: "device_dup" },
      };
    }
  }
  if (hashes) {
    if (await deps.isPhoneSeen(hashes.phoneHash, attempt.studyId)) {
      return {
        ok: false,
        reason: "phone_dup",
        flag: { attemptId: attempt.id, kind: "phone_dup" },
      };
    }
    if (
      hashes.vpaHash &&
      (await deps.isVpaSeen(hashes.vpaHash, attempt.studyId))
    ) {
      return {
        ok: false,
        reason: "vpa_dup",
        flag: { attemptId: attempt.id, kind: "vpa_dup" },
      };
    }
  }

  // (6) payload + checksum present and checksum matches the canonical payload.
  if (body.payload === undefined || body.payload === null) {
    return { ok: false, reason: "missing_payload" };
  }
  const computed = checksumPayload(body.payload);
  if (computed !== body.payload_checksum) {
    return { ok: false, reason: "checksum_mismatch" };
  }

  return {
    ok: true,
    normalized: {
      attemptId: attempt.id,
      participantId: attempt.participantId,
      studyId: attempt.studyId,
      token: attempt.token,
      arm,
      durationS: body.duration_s,
      attentionPass: body.attention,
      payloadChecksum: body.payload_checksum,
      rawPayload: body.payload,
      deviceFingerprint: body.device_fingerprint ?? null,
      // No soft borderline signal exists at verify time yet (z-score TODO above);
      // a completion that cleared every hard gate is clean → auto-release bonus.
      borderline: false,
      // Per-study economics (build #7): the completion pays THIS study's base +
      // bonus. Undefined when a (test) study record omits them → handler falls
      // back to the env amounts.
      ...(study.pricePaise !== undefined ? { basePaise: study.pricePaise } : {}),
      ...(study.bonusPaise !== undefined ? { bonusPaise: study.bonusPaise } : {}),
    },
  };
}

/**
 * The effort-bonus AUTO-RELEASE predicate (build #7). The bonus auto-releases
 * (no operator action needed — scales to 200×N completions) when the completion
 * is clean + quality-ok: it cleared every hard gate (attention pass + duration
 * floor + no fraud flag — all enforced by `verifyCompletion`) AND carries no
 * borderline doubt. A `borderline` completion withholds the bonus to the operator
 * while the base still auto-pays. See `NormalizedCompletion.borderline` for the
 * z-score TODO that will make `borderline` non-trivial.
 */
export function shouldAutoReleaseBonus(
  normalized: NormalizedCompletion,
): boolean {
  return normalized.attentionPass && !normalized.borderline;
}
