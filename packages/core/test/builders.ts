import {
  checksumPayload,
  signPayload,
  type AttemptRecord,
  type StudyRecord,
} from "../src/index.js";

export const SECRET = "test-hmac-secret-please-rotate";

export function makeStudy(overrides: Partial<StudyRecord> = {}): StudyRecord {
  return {
    id: "study_1",
    mode: "data_collection",
    armField: null,
    armValues: null,
    minTimeS: 30,
    hmacSecret: SECRET,
    ...overrides,
  };
}

export function makeAttempt(overrides: Partial<AttemptRecord> = {}): AttemptRecord {
  return {
    id: "attempt_1",
    participantId: "participant_1",
    studyId: "study_1",
    token: "senu_tok_abc",
    arm: null,
    status: "issued",
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    ...overrides,
  };
}

export interface BodyParts {
  token: string;
  attemptId?: string;
  durationS?: number;
  attention?: boolean;
  arm?: string | null;
  payload?: unknown;
  payloadChecksum?: string;
  nonce?: string;
  deviceFingerprint?: string | null;
}

/** Build a completion body object (object form, pre-serialization). */
export function makeBody(parts: BodyParts): Record<string, unknown> {
  const payload = parts.payload ?? { choice: "split", outcome: "ok" };
  return {
    attempt_id: parts.attemptId ?? "attempt_1",
    token: parts.token,
    arm: parts.arm ?? null,
    attention: parts.attention ?? true,
    duration_s: parts.durationS ?? 45,
    payload_checksum: parts.payloadChecksum ?? checksumPayload(payload),
    payload,
    nonce: parts.nonce ?? "nonce-1",
    device_fingerprint: parts.deviceFingerprint ?? null,
  };
}

/** Serialize a body and produce a valid signature over it. */
export function signed(
  body: Record<string, unknown>,
  secret = SECRET,
): { rawBody: string; signature: string } {
  return {
    rawBody: JSON.stringify(body),
    signature: signPayload(secret, body),
  };
}
