import { and, eq, gte, sql } from "drizzle-orm";
import type { OtpRecord, OtpStore } from "@senu/core";
import type { SenuDatabase } from "../client.js";
import { otpCodes, otpRequests } from "../schema.js";

/**
 * Drizzle-backed OtpStore (ARCHITECTURE.md A2). Stores only the salted code hash;
 * `putCode` upserts so a resend replaces the prior code for a phone. Rate-limit
 * requests are an append-only log windowed by `created_at`.
 */
export function createOtpStore(db: SenuDatabase): OtpStore {
  return {
    async putCode(record: OtpRecord) {
      await db
        .insert(otpCodes)
        .values({
          phoneHash: record.phoneHash,
          codeHash: record.codeHash,
          expiresAt: record.expiresAt,
          attempts: record.attempts,
          createdAt: record.createdAt,
        })
        .onConflictDoUpdate({
          target: otpCodes.phoneHash,
          set: {
            codeHash: record.codeHash,
            expiresAt: record.expiresAt,
            attempts: record.attempts,
            createdAt: record.createdAt,
          },
        });
    },

    async getCode(phoneHash: string) {
      const [row] = await db
        .select()
        .from(otpCodes)
        .where(eq(otpCodes.phoneHash, phoneHash));
      if (!row) return null;
      return {
        phoneHash: row.phoneHash,
        codeHash: row.codeHash,
        expiresAt: row.expiresAt,
        attempts: row.attempts,
        createdAt: row.createdAt,
      };
    },

    async incrementAttempts(phoneHash: string) {
      const [row] = await db
        .update(otpCodes)
        .set({ attempts: sql`${otpCodes.attempts} + 1` })
        .where(eq(otpCodes.phoneHash, phoneHash))
        .returning({ attempts: otpCodes.attempts });
      return row?.attempts ?? 0;
    },

    async deleteCode(phoneHash: string) {
      await db.delete(otpCodes).where(eq(otpCodes.phoneHash, phoneHash));
    },

    async countRecentRequests(phoneHash: string, since: Date) {
      const [row] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(otpRequests)
        .where(
          and(
            eq(otpRequests.phoneHash, phoneHash),
            gte(otpRequests.createdAt, since),
          ),
        );
      return row?.n ?? 0;
    },

    async recordRequest(phoneHash: string, at: Date) {
      await db.insert(otpRequests).values({ phoneHash, createdAt: at });
    },
  };
}
