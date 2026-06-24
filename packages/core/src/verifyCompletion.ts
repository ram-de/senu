import { z } from "zod";
import { checksumPayload, verifySignature } from "./crypto.js";
import { isExpired } from "./tokens.js";
import {
  RESPONSE_TIME_WARMUP_MIN,
  RESPONSE_TIME_Z_THRESHOLD,
  isBorderlineByResponseTime,
} from "./responseTime.js";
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
  | "arm_invalid"
  // #121: a REPEAT participant's declared arm did not match the arm their FIRST
  // completion was recorded under. The sticky-arm invariant is enforced at the
  // authority so even a self-declaring (Mode-A/external) task cannot put the same
  // person in two arms of a between-subject A/B. Only possible on a repeat study.
  | "arm_mismatch";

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
   * IMPLEMENTED (#45): this is the response-time z-score gate. The study's
   * EXISTING `completions` ARE its distribution of legitimate response times
   * (rejected attempts never create a row), so AFTER all hard gates pass we
   * aggregate that distribution and flag `borderline=true` ONLY when the
   * completion is suspiciously FAST (`z < −RESPONSE_TIME_Z_THRESHOLD`) past a
   * warm-up (`count >= RESPONSE_TIME_WARMUP_MIN`) with a non-degenerate stddev.
   * It NEVER rejects and NEVER changes an amount — it only WITHHOLDS the
   * effort-bonus for operator review while the base still pays. SLOW completions
   * are NOT borderline (slowness lowers the #46 quality signal, a separate
   * concern). See `responseTime.ts` for the pure helper + the constants.
   */
  borderline: boolean;
  /** The study's BASE payout in paise (build #7), when the study carries it —
   * the per-study source of truth for the completion's base amount. */
  basePaise?: bigint;
  /** The study's EFFORT-BONUS in paise (build #7), when the study carries it. */
  bonusPaise?: bigint;
  /**
   * #121: the study's repeat-participant flag, carried through so `applyCompletion`
   * can DENORMALIZE it onto the completion row (the partial unique index reads it).
   * False/absent ⇒ the row participates in the one-completion-per-participant unique
   * constraint exactly as today.
   */
  allowRepeatParticipants: boolean;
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

  // #121: a study that allows repeat participants intentionally lets the SAME
  // participant (same phone, same device, same VPA) complete it more than once, so
  // the PER-STUDY identity dedup gates below (participant/study, phone, device, vpa)
  // are SKIPPED for it. Default-off (`allowRepeatParticipants` absent/false — every
  // existing study) keeps every gate exactly as before — a strict no-op. The
  // per-ATTEMPT dedup (`getCompletionByAttemptId`) is NEVER relaxed: a single attempt
  // token can still only ever produce one completion (replay protection), so a repeat
  // ALWAYS requires a fresh `startTask`-issued attempt, never a re-POST of an old one.
  const allowRepeat = study.allowRepeatParticipants ?? false;

  // Arm validation for experiments (DESIGN §7.3): the declared arm must be in
  // the allowed set. Data-collection studies have no arm.
  let arm: string | null = null;
  if (study.mode === "experiment") {
    const declared = body.arm ?? attempt.arm ?? null;
    if (declared === null || !(study.armValues ?? []).includes(declared)) {
      return { ok: false, reason: "arm_invalid" };
    }
    // #121 STICKY-ARM ENFORCEMENT (authority-side). On a repeat-enabled experiment a
    // participant can complete more than once, so we must guarantee EVERY completion
    // lands in the SAME arm — otherwise one person could appear in both arms (within-
    // subject contamination of a between-subject test). The first-party PWA runtimes
    // already re-derive a sticky arm server-side, but a Mode-A / external task self-
    // declares its arm, so we enforce it HERE at the sole completion authority: a
    // repeat attempt's declared arm MUST equal the arm the participant's FIRST
    // completion was recorded under. Non-repeat studies never reach this (the per-
    // study dedup blocks a 2nd completion), so the default path is a strict no-op.
    if (allowRepeat) {
      const priorArm = await deps.getPriorArmForParticipantStudy(
        attempt.participantId,
        attempt.studyId,
      );
      if (priorArm !== null && priorArm !== declared) {
        return { ok: false, reason: "arm_mismatch" };
      }
    }
    arm = declared;
  }

  // (4) one-per-task: no existing completion for THIS attempt (always enforced —
  // replay protection), and — for non-repeat studies — none for this (participant,
  // study) pair.
  const existingForAttempt = await deps.getCompletionByAttemptId(attempt.id);
  if (existingForAttempt) {
    return { ok: false, reason: "duplicate_completion" };
  }
  if (!allowRepeat) {
    const dupParticipantStudy = await deps.hasCompletionForParticipantStudy(
      attempt.participantId,
      attempt.studyId,
    );
    if (dupParticipantStudy) {
      return { ok: false, reason: "duplicate_completion" };
    }
  }

  // (5) device / phone / VPA uniqueness via injected lookups — PER-STUDY identity
  // dedup, skipped for a repeat-enabled study (the same person re-playing IS the
  // intent). Unchanged for every default-off study.
  if (!allowRepeat) {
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
  }

  // (6) payload + checksum present and checksum matches the canonical payload.
  if (body.payload === undefined || body.payload === null) {
    return { ok: false, reason: "missing_payload" };
  }
  const computed = checksumPayload(body.payload);
  if (computed !== body.payload_checksum) {
    return { ok: false, reason: "checksum_mismatch" };
  }

  // SUCCESS PATH ONLY (every HARD gate above has passed). Compute the SOFT
  // borderline signal (#45): is this completion suspiciously fast vs the study's
  // own distribution of legitimate response times? This NEVER rejects and NEVER
  // changes an amount — it only WITHHOLDS the effort-bonus for operator review
  // (`shouldAutoReleaseBonus` is `attentionPass && !borderline`); the base pays.
  const responseTimeStats = await deps.getStudyResponseTimeStats(
    attempt.studyId,
  );
  const borderline = isBorderlineByResponseTime({
    durationS: body.duration_s,
    stats: responseTimeStats,
    warmupMin: RESPONSE_TIME_WARMUP_MIN,
    zThreshold: RESPONSE_TIME_Z_THRESHOLD,
  });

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
      // Response-time z-score borderline (#45): true ⇒ suspiciously fast vs the
      // study distribution ⇒ WITHHOLD the effort-bonus for operator review (base
      // still pays). Pre-warmup / degenerate-stddev / not-fast ⇒ false ⇒ clean.
      borderline,
      // #121: carried through so applyCompletion denormalizes it onto the row (the
      // partial unique index predicate reads it). False for every default-off study.
      allowRepeatParticipants: allowRepeat,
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
 * response-time z-score (#45) that sets `borderline` on a suspiciously-fast
 * completion.
 */
export function shouldAutoReleaseBonus(
  normalized: NormalizedCompletion,
): boolean {
  return normalized.attentionPass && !normalized.borderline;
}
