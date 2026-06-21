import { and, count, desc, eq, gt, inArray, notInArray, sql } from "drizzle-orm";
import type {
  AttemptStatusView,
  EarningEntry,
  EarningsStore,
  LiveAttempt,
  StartTaskStudy,
  TaskCard,
  TaskListStore,
  TaskStatusStore,
  TaskStore,
} from "@senu/core";
import type { SenuDatabase } from "../client.js";
import { attempts, completions, payouts, studies } from "../schema.js";

/**
 * Drizzle-backed task-play stores (sequencing step 3, DESIGN §6/§8.1). One factory
 * returns the four read/write seams `@senu/core`'s play-loop logic depends on:
 *
 *   - `TaskStore`        — start a task (issue/resume an attempt).
 *   - `TaskStatusStore`  — poll an attempt's status by token (runner return).
 *   - `TaskListStore`    — available studies for the real Home (excludes completed).
 *   - `EarningsStore`    — the passbook tape (completion + payout state).
 *
 * All are pure DB reads/writes; the play-loop logic stays in core. A completion
 * is the dedup arbiter: "completed" = a completions row exists for (participant,
 * study) (P0-2), so the task-list excludes those studies.
 */
export function createTaskStore(
  db: SenuDatabase,
): TaskStore & TaskStatusStore & TaskListStore & EarningsStore {
  return {
    // --- TaskStore -------------------------------------------------------
    async getStudyForStart(studyId): Promise<StartTaskStudy | null> {
      const [row] = await db
        .select({
          id: studies.id,
          taskUrl: studies.taskUrl,
          targetCompletions: studies.targetCompletions,
        })
        .from(studies)
        .where(eq(studies.id, studyId));
      return row
        ? {
            id: row.id,
            taskUrl: row.taskUrl,
            targetCompletions: row.targetCompletions,
          }
        : null;
    },

    async hasCompletedStudy(participantId, studyId): Promise<boolean> {
      const [row] = await db
        .select({ id: completions.id })
        .from(completions)
        .where(
          and(
            eq(completions.participantId, participantId),
            eq(completions.studyId, studyId),
          ),
        )
        .limit(1);
      return Boolean(row);
    },

    async getLiveAttempt(
      participantId,
      studyId,
      now,
    ): Promise<LiveAttempt | null> {
      const [row] = await db
        .select({
          id: attempts.id,
          token: attempts.token,
          expiresAt: attempts.expiresAt,
        })
        .from(attempts)
        .where(
          and(
            eq(attempts.participantId, participantId),
            eq(attempts.studyId, studyId),
            eq(attempts.status, "issued"),
            gt(attempts.expiresAt, now),
          ),
        )
        .orderBy(desc(attempts.issuedAt))
        .limit(1);
      return row
        ? { id: row.id, token: row.token, expiresAt: row.expiresAt }
        : null;
    },

    async reserveAttempt(input) {
      // Uncapped: no budget check — insert unconditionally (pre-cap behaviour).
      if (input.targetCompletions === null) {
        const [row] = await db
          .insert(attempts)
          .values({
            participantId: input.participantId,
            studyId: input.studyId,
            token: input.token,
            arm: input.arm,
            status: "issued",
            expiresAt: input.expiresAt,
          })
          .returning({ id: attempts.id });
        if (!row) throw new Error("failed to insert attempt");
        return { ok: true, id: row.id };
      }

      // Capped: count-and-insert ATOMICALLY. Lock the study row `FOR UPDATE` so
      // concurrent starts serialize on it — two students at slot N-1 can never
      // both reserve the Nth+1 slot (race-safe; also closes the #11 reuse race).
      // FULL when `completed + live-issued >= target`, where live-issued =
      // `issued` attempts not yet expired (expired issued tokens free the slot).
      const target = input.targetCompletions;
      return db.transaction(async (tx) => {
        // Lock the study row; serializes concurrent reservations on this study.
        await tx
          .select({ id: studies.id })
          .from(studies)
          .where(eq(studies.id, input.studyId))
          .for("update");

        const [completedRow] = await tx
          .select({ value: sql<number>`count(*)::int` })
          .from(completions)
          .where(eq(completions.studyId, input.studyId));
        const completedCount = completedRow?.value ?? 0;

        const [liveRow] = await tx
          .select({ value: sql<number>`count(*)::int` })
          .from(attempts)
          .where(
            and(
              eq(attempts.studyId, input.studyId),
              eq(attempts.status, "issued"),
              gt(attempts.expiresAt, input.liveNow),
            ),
          );
        const liveIssuedCount = liveRow?.value ?? 0;

        if (completedCount + liveIssuedCount >= target) {
          return { ok: false, reason: "study_full" as const };
        }

        const [row] = await tx
          .insert(attempts)
          .values({
            participantId: input.participantId,
            studyId: input.studyId,
            token: input.token,
            arm: input.arm,
            status: "issued",
            expiresAt: input.expiresAt,
          })
          .returning({ id: attempts.id });
        if (!row) throw new Error("failed to insert attempt");
        return { ok: true as const, id: row.id };
      });
    },

    // --- TaskStatusStore -------------------------------------------------
    async getAttemptStatus(
      token,
      participantId,
    ): Promise<AttemptStatusView | null> {
      // Scope to the session participant (codex P1 IDOR): a token alone must not
      // let one participant read another's status. Non-owned/unknown → null.
      const [attempt] = await db
        .select({
          id: attempts.id,
          status: attempts.status,
        })
        .from(attempts)
        .where(
          and(
            eq(attempts.token, token),
            eq(attempts.participantId, participantId),
          ),
        );
      if (!attempt) return null;

      // The completion (if any) carries the price; the payout carries the state.
      const [row] = await db
        .select({
          completionId: completions.id,
          amountPaise: payouts.amountPaise,
          payoutState: payouts.state,
        })
        .from(completions)
        .leftJoin(payouts, eq(payouts.completionId, completions.id))
        .where(eq(completions.attemptId, attempt.id))
        .limit(1);

      return {
        attemptStatus: attempt.status,
        completed: Boolean(row),
        amountPaise: row?.amountPaise ?? null,
        payoutState: row?.payoutState ?? null,
      };
    },

    // --- TaskListStore ---------------------------------------------------
    async listAvailableStudies(participantId): Promise<TaskCard[]> {
      // Studies this participant has already completed (excluded from the feed).
      const completedRows = await db
        .select({ studyId: completions.studyId })
        .from(completions)
        .where(eq(completions.participantId, participantId));
      const completedIds = completedRows.map((r) => r.studyId);

      const rows = await db
        .select({
          studyId: studies.id,
          title: studies.title,
          pricePaise: studies.pricePaise,
          minTimeS: studies.minTimeS,
          targetCompletions: studies.targetCompletions,
        })
        .from(studies)
        .where(
          completedIds.length
            ? notInArray(studies.id, completedIds)
            : sql`true`,
        )
        .orderBy(desc(studies.createdAt));

      // Budget-cap fill per study (build: study budget cap): a card is `full`
      // when completed + live-issued >= target. Counts are computed only for the
      // capped studies on the feed (uncapped studies are never full). Grouped
      // counts so the feed marks a full study greyed instead of letting a student
      // start it and hit study_full after.
      const cappedIds = rows
        .filter((r) => r.targetCompletions !== null)
        .map((r) => r.studyId);

      const fillByStudy = new Map<string, number>();
      if (cappedIds.length) {
        const now = new Date();
        const completedCounts = await db
          .select({ studyId: completions.studyId, value: count() })
          .from(completions)
          .where(inArray(completions.studyId, cappedIds))
          .groupBy(completions.studyId);
        const liveCounts = await db
          .select({ studyId: attempts.studyId, value: count() })
          .from(attempts)
          .where(
            and(
              inArray(attempts.studyId, cappedIds),
              eq(attempts.status, "issued"),
              gt(attempts.expiresAt, now),
            ),
          )
          .groupBy(attempts.studyId);
        for (const c of completedCounts) {
          fillByStudy.set(c.studyId, Number(c.value));
        }
        for (const l of liveCounts) {
          fillByStudy.set(
            l.studyId,
            (fillByStudy.get(l.studyId) ?? 0) + Number(l.value),
          );
        }
      }

      return rows.map((r) => ({
        studyId: r.studyId,
        title: r.title,
        pricePaise: r.pricePaise,
        minTimeS: r.minTimeS,
        full:
          r.targetCompletions !== null &&
          (fillByStudy.get(r.studyId) ?? 0) >= r.targetCompletions,
      }));
    },

    // --- EarningsStore ---------------------------------------------------
    async listEarnings(participantId): Promise<EarningEntry[]> {
      const rows = await db
        .select({
          completionId: completions.id,
          studyTitle: studies.title,
          verifiedAt: completions.verifiedAt,
          amountPaise: payouts.amountPaise,
          payoutState: payouts.state,
          utr: payouts.utr,
        })
        .from(completions)
        .innerJoin(studies, eq(completions.studyId, studies.id))
        .leftJoin(payouts, eq(payouts.completionId, completions.id))
        .where(eq(completions.participantId, participantId))
        .orderBy(desc(completions.verifiedAt));

      return rows.map((r) => ({
        completionId: r.completionId,
        studyTitle: r.studyTitle,
        // A completion always has a payout (applyCompletion creates one in the
        // same txn); fall back to 0 defensively if a row is mid-write.
        amountPaise: r.amountPaise ?? 0n,
        verifiedAt: r.verifiedAt,
        payoutState: r.payoutState ?? null,
        utr: r.utr,
      }));
    },
  };
}
