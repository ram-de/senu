import { z } from "zod";
import {
  type AdminAdmissionDeps,
  MAX_PARTICIPANT_CAP,
  MIN_PARTICIPANT_CAP,
  promoteWaitlisted,
  setAdmissionCap,
  setAutoAdmit,
} from "@senu/core";

/**
 * Pure handlers for the three operator admission actions (issue #42). They MUTATE
 * admission state, so the routes POST + operator-gate them (`requireOperatorApi`).
 * Kept free of Next.js types so they're unit-testable against an in-memory store.
 * ONBOARDING ADMISSION ONLY — never payment.
 *
 *  - Promote   → flip ONE waitlisted participant → admitted (manual concierge).
 *  - Set cap   → change the live admission cap (no redeploy).
 *  - Auto-admit→ flip the toggle; turning it ON drains the existing waitlist.
 */

export interface AdmissionHandlerResponse {
  status: number;
  body: Record<string, unknown>;
}

const promoteSchema = z.object({
  participantId: z.string().uuid("participantId must be a UUID"),
});

const capSchema = z.object({
  cap: z
    .number()
    .int("cap must be an integer")
    .min(MIN_PARTICIPANT_CAP, "cap must be >= 0")
    .max(MAX_PARTICIPANT_CAP, "cap is too large"),
});

const autoAdmitSchema = z.object({
  enabled: z.boolean(),
});

function invalid(errors: string[]): AdmissionHandlerResponse {
  return { status: 400, body: { ok: false, reason: "invalid", errors } };
}

export async function handlePromote(
  raw: unknown,
  deps: AdminAdmissionDeps,
): Promise<AdmissionHandlerResponse> {
  const parsed = promoteSchema.safeParse(raw);
  if (!parsed.success) {
    return invalid(parsed.error.issues.map((i) => i.message));
  }
  const result = await promoteWaitlisted(parsed.data.participantId, deps);
  if (!result.ok) {
    // `already_admitted` is idempotent — a double-promote is harmless (200).
    if (result.reason === "already_admitted") {
      return {
        status: 200,
        body: { ok: true, promoted: false, reason: "already_admitted" },
      };
    }
    return { status: 404, body: { ok: false, reason: result.reason } };
  }
  return { status: 200, body: { ok: true, promoted: true, status: result.status } };
}

export async function handleSetCap(
  raw: unknown,
  deps: AdminAdmissionDeps,
): Promise<AdmissionHandlerResponse> {
  const parsed = capSchema.safeParse(raw);
  if (!parsed.success) {
    return invalid(parsed.error.issues.map((i) => i.message));
  }
  const result = await setAdmissionCap(parsed.data.cap, deps);
  if (!result.ok) {
    return { status: 400, body: { ok: false, reason: result.error } };
  }
  return { status: 200, body: { ok: true, cap: result.cap } };
}

export async function handleSetAutoAdmit(
  raw: unknown,
  deps: AdminAdmissionDeps,
): Promise<AdmissionHandlerResponse> {
  const parsed = autoAdmitSchema.safeParse(raw);
  if (!parsed.success) {
    return invalid(parsed.error.issues.map((i) => i.message));
  }
  const { autoAdmitEnabled, drained } = await setAutoAdmit(
    parsed.data.enabled,
    deps,
  );
  return {
    status: 200,
    // `drained` is how many waitlisted participants were promoted on flip-ON.
    body: { ok: true, autoAdmitEnabled, drained },
  };
}
