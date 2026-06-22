import { and, asc, count, eq, lt, sql } from "drizzle-orm";
import type {
  AdmissionConfig,
  AdmissionDecisionResult,
  AdmissionSettings,
  AdmissionStore,
  AdminAdmissionStore,
  CreateAdmittedInput,
  ExistingAdmission,
  WaitlistRow,
} from "@senu/core";
import { decideAdmission } from "@senu/core";
import type { SenuDatabase } from "../client.js";
import { APP_SETTINGS_ID, appSettings, participants } from "../schema.js";

/**
 * Drizzle-backed admission stores (issue #42). Implements both the participant
 * AdmissionStore (the atomic admit-vs-waitlist gate) and the operator
 * AdminAdmissionStore (settings, waitlist read, manual + auto-admit promotion).
 *
 * ATOMICITY mirrors startTask.ts's budget cap: the admit decision locks the
 * single `app_settings` row `FOR UPDATE`, reads the live cap + auto-admit AND the
 * admitted-count under that lock, decides, and inserts — all in one transaction —
 * so concurrent over-cap signups can never both be admitted past the cap. The
 * settings row also serializes the auto-admit drain against the gate, so a signup
 * racing a "flip ON" drain is consistently either admitted directly or drained.
 *
 * Defaults (cap 200, autoAdmit false) live in the column defaults; the gate
 * ensures the singleton row exists (insert-if-absent) before locking it.
 */

const DEFAULT_CAP = 200;

/** Mask a phone hash for the operator view (we only ever store a hash). */
function maskPhoneHash(phoneHash: string): string {
  return `#${phoneHash.slice(0, 6)}`;
}

/**
 * Ensure the singleton settings row exists, then return it locked `FOR UPDATE`
 * inside `tx`. Insert-if-absent is idempotent (ON CONFLICT DO NOTHING); the
 * subsequent locked SELECT serializes all admission decisions + the drain.
 */
async function lockSettings(
  tx: SenuDatabase,
): Promise<{ cap: number; autoAdmit: boolean }> {
  await tx
    .insert(appSettings)
    .values({ id: APP_SETTINGS_ID })
    .onConflictDoNothing();
  const [row] = await tx
    .select({
      cap: appSettings.participantCap,
      autoAdmit: appSettings.autoAdmitEnabled,
    })
    .from(appSettings)
    .where(eq(appSettings.id, APP_SETTINGS_ID))
    .for("update");
  return {
    cap: row?.cap ?? DEFAULT_CAP,
    autoAdmit: row?.autoAdmit ?? false,
  };
}

export function createAdmissionStore(db: SenuDatabase): AdmissionStore {
  return {
    async getAdmissionConfig(): Promise<AdmissionConfig> {
      const [row] = await db
        .select({
          cap: appSettings.participantCap,
          autoAdmit: appSettings.autoAdmitEnabled,
        })
        .from(appSettings)
        .where(eq(appSettings.id, APP_SETTINGS_ID));
      return {
        cap: row?.cap ?? DEFAULT_CAP,
        autoAdmit: row?.autoAdmit ?? false,
      };
    },

    async getAdmissionByPhoneHash(
      phoneHash: string,
    ): Promise<ExistingAdmission | null> {
      const [row] = await db
        .select({
          id: participants.id,
          status: participants.admissionStatus,
          upiVpaHash: participants.upiVpaHash,
          createdAt: participants.createdAt,
        })
        .from(participants)
        .where(eq(participants.phoneHash, phoneHash))
        .limit(1);
      if (!row) return null;

      // FIFO waitlist position: count of waitlisted rows with an EARLIER signup,
      // +1. Only meaningful when this participant is waitlisted.
      let waitlistPosition: number | null = null;
      if (row.status === "waitlisted") {
        const [c] = await db
          .select({ value: count() })
          .from(participants)
          .where(
            and(
              eq(participants.admissionStatus, "waitlisted"),
              lt(participants.createdAt, row.createdAt),
            ),
          );
        waitlistPosition = Number(c?.value ?? 0) + 1;
      }

      return {
        participantId: row.id,
        status: row.status,
        hasUpi: row.upiVpaHash !== null,
        waitlistPosition,
      };
    },

    async createWithAdmissionDecision(
      input: CreateAdmittedInput,
      now: Date,
    ): Promise<AdmissionDecisionResult> {
      return db.transaction(async (tx) => {
        // Lock the settings row → serialize the gate + read the live config.
        const config = await lockSettings(tx);

        // Admitted-count under the lock (the cap's numerator). Concurrent signups
        // serialize on the settings lock, so this count + the decision + the
        // insert are race-safe — two over-cap signups can't both be admitted.
        const [admittedRow] = await tx
          .select({ value: count() })
          .from(participants)
          .where(eq(participants.admissionStatus, "admitted"));
        const admittedCount = Number(admittedRow?.value ?? 0);

        const status = decideAdmission(admittedCount, config);

        const [row] = await tx
          .insert(participants)
          .values({
            phoneHash: input.phoneHash,
            college: input.college,
            collegeType: input.collegeType,
            year: input.year,
            city: input.city,
            lang: input.lang,
            admissionStatus: status,
            admittedAt: status === "admitted" ? now : null,
            // FIFO ordering fix: stamp createdAt with clock_timestamp(), which is
            // evaluated WHEN THIS INSERT RUNS — i.e. after the settings lock is
            // held — not at transaction start. Postgres `now()` (the column
            // default) returns transaction-start time, so a signup that WAITED on
            // the `FOR UPDATE` lock could commit an EARLIER created_at than one
            // that acquired the lock first, corrupting FIFO order. Because every
            // admit serializes on the settings lock, clock_timestamp() advances
            // strictly in lock-acquisition order → true FIFO.
            createdAt: sql`clock_timestamp()`,
          })
          .returning({ id: participants.id });
        if (!row) throw new Error("participant insert returned no row");

        let waitlistPosition: number | null = null;
        if (status === "waitlisted") {
          // 1-based FIFO position. The row we just inserted is the NEWEST
          // waitlisted signup (created under this lock), so its rank by signup
          // time == the total count of waitlisted rows now. The ordering is
          // correct because createdAt is stamped via clock_timestamp() evaluated
          // at INSERT time under the settings lock (see above) — lock-acquisition
          // order == created_at order — so the full waitlisted count IS this
          // row's rank, with no now/default skew to correct for.
          const [c] = await tx
            .select({ value: count() })
            .from(participants)
            .where(eq(participants.admissionStatus, "waitlisted"));
          waitlistPosition = Number(c?.value ?? 0);
        }

        return { participantId: row.id, status, waitlistPosition };
      });
    },
  };
}

export function createAdminAdmissionStore(
  db: SenuDatabase,
): AdminAdmissionStore {
  return {
    async getSettings(): Promise<AdmissionSettings> {
      const [row] = await db
        .select({
          participantCap: appSettings.participantCap,
          autoAdmitEnabled: appSettings.autoAdmitEnabled,
        })
        .from(appSettings)
        .where(eq(appSettings.id, APP_SETTINGS_ID));
      return {
        participantCap: row?.participantCap ?? DEFAULT_CAP,
        autoAdmitEnabled: row?.autoAdmitEnabled ?? false,
      };
    },

    async setParticipantCap(cap: number, now: Date): Promise<void> {
      await db
        .insert(appSettings)
        .values({ id: APP_SETTINGS_ID, participantCap: cap, updatedAt: now })
        .onConflictDoUpdate({
          target: appSettings.id,
          set: { participantCap: cap, updatedAt: now },
        });
    },

    async setAutoAdmit(
      enabled: boolean,
      now: Date,
    ): Promise<{ drained: number }> {
      return db.transaction(async (tx) => {
        // Lock + upsert the flag inside the same transaction as the drain so a
        // concurrent signup can't slip between the flip and the promote.
        await tx
          .insert(appSettings)
          .values({ id: APP_SETTINGS_ID, autoAdmitEnabled: enabled, updatedAt: now })
          .onConflictDoUpdate({
            target: appSettings.id,
            set: { autoAdmitEnabled: enabled, updatedAt: now },
          });
        // Re-lock the row we just upserted to serialize against the gate.
        await tx
          .select({ id: appSettings.id })
          .from(appSettings)
          .where(eq(appSettings.id, APP_SETTINGS_ID))
          .for("update");

        if (!enabled) return { drained: 0 };

        // Drain: promote ALL currently-waitlisted participants → admitted, FIFO.
        // A single UPDATE flips them atomically; admittedAt stamps the promotion
        // time. (Order is immaterial to the set update — every waitlisted row is
        // promoted; FIFO is the audit/position semantics, already preserved by
        // createdAt.) Idempotent: an empty waitlist drains 0.
        const drained = await tx
          .update(participants)
          .set({ admissionStatus: "admitted", admittedAt: now })
          .where(eq(participants.admissionStatus, "waitlisted"))
          .returning({ id: participants.id });
        return { drained: drained.length };
      });
    },

    async countWaitlisted(): Promise<number> {
      const [c] = await db
        .select({ value: count() })
        .from(participants)
        .where(eq(participants.admissionStatus, "waitlisted"));
      return Number(c?.value ?? 0);
    },

    async listWaitlist(limit = 500): Promise<WaitlistRow[]> {
      const rows = await db
        .select({
          id: participants.id,
          phoneHash: participants.phoneHash,
          college: participants.college,
          collegeType: participants.collegeType,
          city: participants.city,
          createdAt: participants.createdAt,
        })
        .from(participants)
        .where(eq(participants.admissionStatus, "waitlisted"))
        // FIFO order by signup time, with id as a deterministic tie-breaker so
        // two rows sharing a createdAt (e.g. a clock_timestamp() collision at
        // microsecond resolution) still list in a stable, total order.
        .orderBy(asc(participants.createdAt), asc(participants.id))
        .limit(limit);
      return rows.map((r, i) => ({
        participantId: r.id,
        maskedPhone: maskPhoneHash(r.phoneHash),
        college: r.college,
        collegeType: r.collegeType,
        city: r.city,
        createdAt: r.createdAt,
        position: i + 1,
      }));
    },

    async promoteOne(
      participantId: string,
      now: Date,
    ): Promise<
      | { promoted: true }
      | { promoted: false; reason: "not_found" | "already_admitted" }
    > {
      return db.transaction(async (tx) => {
        // Lock the participant row, then flip waitlisted → admitted. The
        // conditional UPDATE makes a double-promote a no-op (already admitted).
        const [row] = await tx
          .select({ status: participants.admissionStatus })
          .from(participants)
          .where(eq(participants.id, participantId))
          .for("update");
        if (!row) return { promoted: false, reason: "not_found" as const };
        if (row.status === "admitted") {
          return { promoted: false, reason: "already_admitted" as const };
        }
        await tx
          .update(participants)
          .set({ admissionStatus: "admitted", admittedAt: now })
          .where(eq(participants.id, participantId));
        return { promoted: true as const };
      });
    },
  };
}
