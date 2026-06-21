import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  attemptStatusEnum,
  completions,
  fraudKindEnum,
  ledgerBookEnum,
  ledgerDirectionEnum,
  participants,
  payoutStateEnum,
  studyModeEnum,
} from "../src/schema.js";

const here = dirname(fileURLToPath(import.meta.url));
const migrationDir = join(here, "..", "migrations");

// Schema smoke test (no DB): asserts the enum value sets the rest of the system
// depends on. The repo layer itself is integration-bound (real Postgres) and is
// exercised end-to-end via the @senu/core fakes + the console webhook test.
describe("db schema enums", () => {
  it("ledger books are exactly cash/payout/cost", () => {
    expect(ledgerBookEnum.enumValues).toEqual(["cash", "payout", "cost"]);
  });

  it("ledger directions are debit/credit", () => {
    expect(ledgerDirectionEnum.enumValues).toEqual(["debit", "credit"]);
  });

  it("payout states cover the full async state machine", () => {
    expect(payoutStateEnum.enumValues).toEqual([
      "created",
      "approved",
      "processing",
      "paid",
      "failed",
      "reversed",
    ]);
  });

  it("attempt statuses", () => {
    expect(attemptStatusEnum.enumValues).toEqual([
      "issued",
      "completed",
      "rejected",
      "expired",
    ]);
  });

  it("study modes", () => {
    expect(studyModeEnum.enumValues).toEqual([
      "data_collection",
      "experiment",
    ]);
  });

  it("fraud kinds include vpa_dup and velocity", () => {
    expect(fraudKindEnum.enumValues).toEqual([
      "too_fast",
      "attention_fail",
      "device_dup",
      "phone_dup",
      "vpa_dup",
      "velocity",
    ]);
  });
});

// P0-2: race-safe dedup is enforced by DB constraints, not read-before-write.
describe("db schema dedup constraints (P0-2)", () => {
  const cols = getTableColumns(completions);
  const pCols = getTableColumns(participants);

  it("completions carries denormalized dedup columns", () => {
    // participant_id / study_id / token are NOT NULL; device_fingerprint is
    // nullable (the runner may not supply one).
    expect(cols.participantId.notNull).toBe(true);
    expect(cols.studyId.notNull).toBe(true);
    expect(cols.token.notNull).toBe(true);
    expect(cols.deviceFingerprint.notNull).toBe(false);
    expect(cols.deviceFingerprint.name).toBe("device_fingerprint");
  });

  it("participants.upi_vpa_hash is nullable-unique (phone_hash stays unique)", () => {
    expect(pCols.upiVpaHash.isUnique).toBe(true);
    expect(pCols.upiVpaHash.notNull).toBe(false);
    expect(pCols.phoneHash.isUnique).toBe(true);
    expect(pCols.phoneHash.notNull).toBe(true);
  });

  it("the latest migration adds the unique(participant,study) + vpa constraints", () => {
    const journal = JSON.parse(
      readFileSync(join(migrationDir, "meta", "_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    const latest = journal.entries[journal.entries.length - 1];
    expect(latest).toBeDefined();
    const sql = readFileSync(
      join(migrationDir, `${latest!.tag}.sql`),
      "utf8",
    );
    expect(sql).toContain(
      'CREATE UNIQUE INDEX "completions_participant_study_idx"',
    );
    expect(sql).toContain('"participant_id","study_id"');
    expect(sql).toContain('ADD COLUMN "device_fingerprint" text');
    expect(sql).toContain(
      'ADD CONSTRAINT "participants_upi_vpa_hash_unique" UNIQUE("upi_vpa_hash")',
    );
  });
});
