import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createVerifyDeps } from "../src/repos/verifyDeps.js";
import type { SenuDatabase } from "../src/client.js";

/**
 * P1-4: `isDeviceSeen` must be a REAL query against `completions` filtered by
 * (device_fingerprint, study_id), not the old `return false` stub.
 *
 * We feed `createVerifyDeps` a fake `db` that implements just the slice of the
 * Drizzle builder the repo uses: `select().from().where().limit()`. The fake
 * compiles the `where` SQL with the real `PgDialect`, so the test asserts the
 * actual query shape (columns + bound params), then resolves rows by matching
 * those params against a seeded completions table. This proves a repeated
 * device fingerprint within the same study is detected — and that a different
 * study is NOT a false positive — through the real query the repo issues.
 */

interface CompletionRow {
  device_fingerprint: string | null;
  study_id: string;
}

const dialect = new PgDialect();

/** A fake completions-only `db.select().from().where().limit()`. */
function fakeDb(rows: CompletionRow[]): {
  db: SenuDatabase;
  lastSql: { text: string } | null;
} {
  const ref = { lastSql: null as { text: string } | null };

  const builder = {
    from() {
      return this;
    },
    where(cond: SQL) {
      const { sql, params } = dialect.sqlToQuery(cond);
      ref.lastSql = { text: sql };
      // Match the device+study predicate using the bound params in order.
      const [fp, studyId] = params as [string, string];
      const matched = rows.filter(
        (r) => r.device_fingerprint === fp && r.study_id === studyId,
      );
      return {
        async limit() {
          return matched.slice(0, 1).map((r) => ({ id: "completion_id" }));
        },
      };
    },
  };

  const db = {
    select() {
      return builder;
    },
  } as unknown as SenuDatabase;

  return { db, lastSql: ref.lastSql };
}

describe("verifyDeps.isDeviceSeen (P1-4)", () => {
  const STUDY = "study_1";

  it("issues a real query filtering on device_fingerprint AND study_id", async () => {
    const { db } = fakeDb([]);
    const deps = createVerifyDeps(db, () => "secret");

    let capturedSql = "";
    // Wrap select to capture the compiled where.
    const realSelect = db.select.bind(db);
    (db as { select: unknown }).select = (...args: unknown[]) => {
      const b = (realSelect as (...a: unknown[]) => Record<string, unknown>)(
        ...args,
      );
      const realWhere = (b.where as (c: SQL) => unknown).bind(b);
      b.where = (cond: SQL) => {
        capturedSql = dialect.sqlToQuery(cond).sql;
        return realWhere(cond);
      };
      return b;
    };

    await deps.isDeviceSeen("fp_unseen", STUDY);
    expect(capturedSql).toContain("device_fingerprint");
    expect(capturedSql).toContain("study_id");
  });

  it("returns true for a repeated device fingerprint within the same study", async () => {
    const { db } = fakeDb([{ device_fingerprint: "fp_dup", study_id: STUDY }]);
    const deps = createVerifyDeps(db, () => "secret");
    expect(await deps.isDeviceSeen("fp_dup", STUDY)).toBe(true);
  });

  it("returns false for the same fingerprint in a DIFFERENT study", async () => {
    const { db } = fakeDb([
      { device_fingerprint: "fp_dup", study_id: "other_study" },
    ]);
    const deps = createVerifyDeps(db, () => "secret");
    expect(await deps.isDeviceSeen("fp_dup", STUDY)).toBe(false);
  });

  it("returns false (no query) for an empty fingerprint", async () => {
    const { db } = fakeDb([{ device_fingerprint: "", study_id: STUDY }]);
    const deps = createVerifyDeps(db, () => "secret");
    expect(await deps.isDeviceSeen("", STUDY)).toBe(false);
  });
});
