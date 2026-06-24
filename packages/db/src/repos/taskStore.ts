import { and, count, desc, eq, gt, inArray, isNull, notInArray, sql } from "drizzle-orm";
import {
  RESERVATION_GRACE_MS,
  type AttemptStatusView,
  type EarningEntry,
  type EarningsStore,
  type LiveAttempt,
  type StartTaskStudy,
  type TaskCard,
  type TaskListStore,
  type TaskStatusStore,
  type TaskStore,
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
          lockedAt: studies.lockedAt,
          allowRepeatParticipants: studies.allowRepeatParticipants,
        })
        .from(studies)
        .where(eq(studies.id, studyId));
      return row
        ? {
            id: row.id,
            taskUrl: row.taskUrl,
            targetCompletions: row.targetCompletions,
            lockedAt: row.lockedAt,
            // #121: drives startTask's already-completed gate skip.
            allowRepeatParticipants: row.allowRepeatParticipants,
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
      // Grace cutoff for counting live-issued: an attempt holds its slot until
      // `grace` AFTER expiry, covering the window where a completion accepted
      // just before expiry is still committing (codex P0). `now` (strict) is the
      // cutoff for the same-participant reuse re-check.
      const graceCutoff = new Date(
        input.now.getTime() - RESERVATION_GRACE_MS,
      );

      // ONE `FOR UPDATE` txn over the study row is the whole concurrency story:
      // the launch URL, the budget cap, and the count-and-insert are all read &
      // enforced against the study AS IT IS NOW — never a stale pre-lock value.
      // That same exclusive lock serializes against (a) `updateStudy`'s edit lock
      // — a frozen-field/cap edit either commits before this read (we see the new
      // terms) or waits behind it (frozen while in flight) — and (b) concurrent
      // reservations on this study, so a cap can never be oversold. `input.
      // targetCompletions` is only the caller's PRE-lock hint; the authoritative
      // cap is `locked.targetCompletions`, read here. Uncapped studies pay a
      // small serialization cost for this guarantee — negligible at our scale,
      // and the price of a race-free edit/issue contract.
      return db.transaction(async (tx) => {
        const [locked] = await tx
          .select({
            taskUrl: studies.taskUrl,
            targetCompletions: studies.targetCompletions,
          })
          .from(studies)
          .where(eq(studies.id, input.studyId))
          .for("update");
        // The study was deleted between startTask's pre-read and this FOR UPDATE
        // lock (operator delete of a 0-completion study). Return the typed miss
        // so startTask maps it to `study_not_found` — the same graceful failure
        // as a pre-read miss — instead of throwing a 500 at the participant.
        if (!locked) return { ok: false, reason: "study_not_found" as const };
        const target = locked.targetCompletions;

        // Capped studies only: same-participant reuse + budget enforcement.
        // (Uncapped inserts unconditionally — same-participant double-issue is
        // benign with no cap; the dup-completion guard prevents double pay and
        // startTask's pre-check handles the common sequential re-open.)
        if (target !== null) {
          // Same-participant reuse UNDER the lock: if this participant already
          // has a live (issued + unexpired by strict `now`) attempt, return it
          // instead of burning a second slot (codex P1, #11).
          const [existing] = await tx
            .select({
              id: attempts.id,
              token: attempts.token,
              expiresAt: attempts.expiresAt,
            })
            .from(attempts)
            .where(
              and(
                eq(attempts.participantId, input.participantId),
                eq(attempts.studyId, input.studyId),
                eq(attempts.status, "issued"),
                gt(attempts.expiresAt, input.now),
              ),
            )
            .orderBy(desc(attempts.issuedAt))
            .limit(1);
          if (existing) {
            return {
              ok: true as const,
              id: existing.id,
              token: existing.token,
              expiresAt: existing.expiresAt,
              reused: true,
              taskUrl: locked.taskUrl,
            };
          }

          // FULL when `completed + live-issued >= target`, where live-issued =
          // `issued` attempts past `graceCutoff` (a just-expired attempt whose
          // completion is mid-commit still holds its slot; truly-abandoned
          // tokens free their slot `grace` after expiry).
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
                gt(attempts.expiresAt, graceCutoff),
              ),
            );
          const liveIssuedCount = liveRow?.value ?? 0;

          if (completedCount + liveIssuedCount >= target) {
            return { ok: false, reason: "study_full" as const };
          }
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
        return {
          ok: true as const,
          id: row.id,
          token: input.token,
          expiresAt: input.expiresAt,
          reused: false,
          taskUrl: locked.taskUrl,
        };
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

      // The completion (if any) carries the price; the BASE payout carries the
      // state the seal reads. Scope to `leg='base'` so the bonus leg (build #7)
      // doesn't surface here — the seal confirms the base; the bonus rides the
      // passbook with its own honest state.
      const [row] = await db
        .select({
          completionId: completions.id,
          amountPaise: payouts.amountPaise,
          payoutState: payouts.state,
        })
        .from(completions)
        .leftJoin(
          payouts,
          and(
            eq(payouts.completionId, completions.id),
            eq(payouts.leg, "base"),
          ),
        )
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
      // Studies this participant has already completed AND that do NOT allow repeats
      // (#121) are excluded from the feed. A REPEAT-enabled study the participant has
      // completed STAYS on the feed (the whole point — they can play it again), so we
      // only collect the non-repeat completed study ids here. The denormalized
      // `allow_repeat_participants` on the completion row makes this a single read.
      const completedRows = await db
        .select({ studyId: completions.studyId })
        .from(completions)
        .where(
          and(
            eq(completions.participantId, participantId),
            eq(completions.allowRepeatParticipants, false),
          ),
        );
      const completedIds = completedRows.map((r) => r.studyId);

      const rows = await db
        .select({
          studyId: studies.id,
          title: studies.title,
          pricePaise: studies.pricePaise,
          bonusPaise: studies.bonusPaise,
          minTimeS: studies.minTimeS,
          targetCompletions: studies.targetCompletions,
        })
        .from(studies)
        .where(
          // Operator-locked studies are hidden from the feed (mirrors the
          // startTask write gate). Composed with the completed-exclusion filter.
          and(
            isNull(studies.lockedAt),
            completedIds.length
              ? notInArray(studies.id, completedIds)
              : sql`true`,
          ),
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
        // Match the reservation gate's grace cutoff so the feed's `full` flag
        // agrees with what reserveAttempt would actually do (codex P0 grace).
        const now = new Date(Date.now() - RESERVATION_GRACE_MS);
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
        bonusPaise: r.bonusPaise,
        minTimeS: r.minTimeS,
        full:
          r.targetCompletions !== null &&
          (fillByStudy.get(r.studyId) ?? 0) >= r.targetCompletions,
      }));
    },

    // --- EarningsStore ---------------------------------------------------
    async listEarnings(participantId): Promise<EarningEntry[]> {
      // The BASE leg is the headline amount per completion (build #7). Scope the
      // payout join to `leg='base'` so the two legs don't double the row.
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
        .leftJoin(
          payouts,
          and(
            eq(payouts.completionId, completions.id),
            eq(payouts.leg, "base"),
          ),
        )
        .where(eq(completions.participantId, participantId))
        .orderBy(desc(completions.verifiedAt));

      // The BONUS leg per completion (build #7), surfaced honestly alongside the
      // base. A held/created/processing bonus is NOT confirmed money (ink, never
      // green); only a `paid` bonus may render payout-green (§9).
      const bonusRows = await db
        .select({
          completionId: payouts.completionId,
          amountPaise: payouts.amountPaise,
          payoutState: payouts.state,
          utr: payouts.utr,
        })
        .from(payouts)
        .innerJoin(completions, eq(payouts.completionId, completions.id))
        .where(
          and(
            eq(completions.participantId, participantId),
            eq(payouts.leg, "bonus"),
          ),
        );
      const bonusByCompletion = new Map(
        bonusRows.map((b) => [
          b.completionId,
          {
            amountPaise: b.amountPaise,
            payoutState: b.payoutState,
            utr: b.utr,
          },
        ]),
      );

      return rows.map((r) => ({
        completionId: r.completionId,
        studyTitle: r.studyTitle,
        // A completion always has a base payout (applyCompletion creates one in
        // the same txn); fall back to 0 defensively if a row is mid-write.
        amountPaise: r.amountPaise ?? 0n,
        verifiedAt: r.verifiedAt,
        payoutState: r.payoutState ?? null,
        utr: r.utr,
        bonus: bonusByCompletion.get(r.completionId) ?? null,
      }));
    },
  };
}
