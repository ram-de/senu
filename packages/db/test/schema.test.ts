import { describe, expect, it } from "vitest";
import {
  attemptStatusEnum,
  fraudKindEnum,
  ledgerBookEnum,
  ledgerDirectionEnum,
  payoutStateEnum,
  studyModeEnum,
} from "../src/schema.js";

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
