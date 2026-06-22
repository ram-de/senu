import { describe, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  applyCompletion,
  applyTerminalTransition,
  buildPanelExport,
  DevPayoutProvider,
  panelRowsToCsv,
  processPayout,
  verifyCompletion,
  type NormalizedCompletion,
  type PayoutRecord,
  type RawPanelRow,
} from "../src/index.js";
import { makeAttempt, makeBody, makeStudy, SECRET, signed } from "./builders.js";
import { createFakeApplyDeps, createFakeVerifyDeps } from "./fakes.js";
import { createFakePayoutStore, type SeedPayout } from "./payoutFakes.js";

/**
 * END-TO-END FEEDER DRY-RUN (the Phase-1 finish-line proof).
 *
 * "1 real Sidira study" can't be RUN until the founder-owned launch items exist
 * (deployed app/api on senulabs.ai, RazorpayX KYC, WhatsApp/Meta OTP approval,
 * real TN students, the Sidira–Senu data agreement that fixes the final ingest
 * contract). What we CAN prove today — with zero live infra — is that Senu's own
 * pipeline is correct end to end and produces the exact anonymized dataset Sidira
 * would receive. Every external dependency is replaced by the SAME seam the
 * production code already uses for dev/test:
 *
 *   live api.senulabs.ai/complete webhook → verifyCompletion() called in-process
 *                                            with a locally-computed HMAC
 *   RazorpayX (real money)               → DevPayoutProvider + in-memory ledger
 *   WhatsApp OTP signup                  → participants constructed via the store
 *   deployed Postgres                    → in-memory fakes (mirror the Drizzle repos)
 *
 * The harness runs the whole loop for a seeded cohort —
 *   seed funded study → verify (HMAC) → applyCompletion (ledger + payouts)
 *   → settle base payouts to `paid` → buildPanelExport → assert anonymized —
 * and writes a committed sample dataset to ../samples so we have a tangible
 * artifact of what the hand-off looks like. It deliberately does NOT prove the
 * live-infra wiring; that is founder-gated by design (see samples/DRY_RUN.md).
 */

const COMPLETION_ACCOUNTS = { cost: "acct_cost", payout: "acct_payout" };
const SETTLEMENT_ACCOUNTS = { payout: "acct_payout", cash: "acct_cash" };
const STUDY_ID = "study_split_the_loot";
const BASE_PAISE = 5000n; // ₹50 base
const BONUS_PAISE = 2000n; // ₹20 effort-bonus
const SUPPRESSION_K = 5;

/** A seeded participant: their bucketable demographics + a deterministic
 * time-on-task. Demographics live on the participant (NOT the completion) and are
 * joined onto the panel row exactly as the real `listRawPanelRows` does. */
interface SeedParticipant {
  collegeType: string;
  region: string;
  durationS: number;
}

/**
 * A realistic-shaped cohort that exercises k-anonymity suppression:
 *  - 6 in {tier1, chennai}     → cell of 6 ≥ k → SURVIVES
 *  - 5 in {tier1, coimbatore}  → cell of 5 ≥ k → SURVIVES
 *  - 1 in {tier2, madurai}     → singleton  < k → SUPPRESSED (the rare-cell privacy
 *                                                 guarantee, demonstrated live)
 * → 12 clean completions in, 11 emitted, 1 suppressed.
 */
const COHORT: SeedParticipant[] = [
  ...Array.from({ length: 6 }, (_, i) => ({
    collegeType: "tier1",
    region: "chennai",
    durationS: 48 + i * 3,
  })),
  ...Array.from({ length: 5 }, (_, i) => ({
    collegeType: "tier1",
    region: "coimbatore",
    durationS: 52 + i * 2,
  })),
  { collegeType: "tier2", region: "madurai", durationS: 61 },
];

/** A fixed base date so the coarsened `verified_at` (and thus the sample CSV) is
 * deterministic across runs — the artifact is a snapshot, not a moving target. */
const BASE_DAY = new Date("2026-06-01T09:00:00.000Z");

interface FeederResult {
  rawRows: RawPanelRow[];
  exportResult: ReturnType<typeof buildPanelExport>;
  csv: string;
  /** Payouts settled to `paid` across BOTH legs (base + auto-released bonus). */
  paidPayouts: number;
  completions: number;
}

/** Drive the whole feeder loop for the cohort against the real services. */
async function runFeeder(): Promise<FeederResult> {
  const study = makeStudy({ id: STUDY_ID, hmacSecret: SECRET, minTimeS: 30 });
  // ONE ledger + completion world for the whole cohort (one study's books).
  const { deps: applyDeps } = createFakeApplyDeps();
  // Both legs settle: the base AND the auto-released effort-bonus.
  const settleablePayouts: PayoutRecord[] = [];
  const rawRows: RawPanelRow[] = [];

  for (let i = 0; i < COHORT.length; i++) {
    const seed = COHORT[i]!;
    const participantId = `participant_${i + 1}`;
    const attemptId = `attempt_${i + 1}`;
    const token = `senu_tok_${i + 1}`;
    const attempt = makeAttempt({ id: attemptId, participantId, studyId: STUDY_ID, token });

    // (1) VERIFY — the HMAC-signed completion, exactly as the webhook would. The
    // body is signed with the study secret; verifyCompletion re-derives + checks.
    const body = makeBody({ token, attemptId, durationS: seed.durationS, attention: true });
    const verify = await verifyCompletion(
      signed(body, SECRET),
      createFakeVerifyDeps({ study, attempt }),
    );
    expect(verify.ok).toBe(true);
    if (!verify.ok) throw new Error(`verify failed: ${verify.reason}`);
    const normalized: NormalizedCompletion = verify.normalized;

    // (2) APPLY — record completion + post the balanced cost txn + enqueue the
    // base payout and the (auto-released) effort-bonus leg, in ONE transaction.
    const applied = await applyCompletion(
      {
        normalized,
        basePaise: BASE_PAISE,
        bonusPaise: BONUS_PAISE,
        bonusAutoRelease: normalized.attentionPass && !normalized.borderline,
        accounts: COMPLETION_ACCOUNTS,
      },
      applyDeps,
    );
    expect(applied.duplicate).toBe(false);
    if (applied.duplicate) throw new Error("unexpected duplicate");
    expect(applied.payoutCreated).toBe(true);
    expect(applied.bonusReleased).toBe(true); // clean completion → bonus released
    expect(applied.bonusPayout).not.toBeNull();
    settleablePayouts.push(applied.payout);
    if (applied.bonusPayout) settleablePayouts.push(applied.bonusPayout);

    // (3) Build the raw panel row from the completion + the participant's
    // demographics (the join `listRawPanelRows` performs). No PII is carried —
    // participantId is here ONLY so the export can derive the pseudonym, then drop
    // it; phone/VPA/token never enter this object.
    rawRows.push({
      participantId,
      studyId: normalized.studyId,
      attemptId: normalized.attemptId,
      collegeType: seed.collegeType,
      region: seed.region,
      ageYears: null, // no age column in the Phase-1 schema — honest `unknown` band
      arm: normalized.arm,
      attentionPass: normalized.attentionPass,
      durationS: normalized.durationS,
      tooFast: false,
      fraudKinds: [],
      verifiedAt: new Date(BASE_DAY.getTime() + i * 86_400_000),
    });
  }

  // (4) SETTLE every payout — BOTH legs (base + auto-released bonus) — to `paid`
  // through the real state machine (the money round-trip). Bridge the payouts
  // applyCompletion created into a payout store, then processPayout (created →
  // processing) + applyTerminalTransition (processing → paid, with a UTR). This is
  // what RazorpayX + the reconciler do in prod; here the DevPayoutProvider stands
  // in for the bank.
  const seed: SeedPayout[] = settleablePayouts.map((p) => ({
    id: p.id,
    completionId: p.completionId,
    participantId: p.participantId,
    amountPaise: p.amountPaise,
    state: "created",
    leg: p.leg,
    idempotencyKey: p.idempotencyKey,
  }));
  const { store: payoutStore, payouts } = createFakePayoutStore(seed);
  const processDeps = {
    payouts: payoutStore,
    provider: new DevPayoutProvider(),
    async resolveFundAccountRef(pid: string) {
      return `fa_dev_${pid}`;
    },
  };
  let paidPayouts = 0;
  for (const p of settleablePayouts) {
    const proc = await processPayout(p.id, processDeps);
    expect(proc.status).toBe("processed");
    const term = await applyTerminalTransition(p.id, "paid", `UTR_${p.id}`, {
      payouts: payoutStore,
      accounts: SETTLEMENT_ACCOUNTS,
    });
    expect(term.status).toBe("applied");
    if (payouts.get(p.id)?.state === "paid") paidPayouts++;
  }

  // (5) EXPORT — the anonymized panel the hand-off ships. k-anon suppression,
  // HMAC pseudonyms, age-banding, time coarsening, all in the pure transform.
  const exportResult = buildPanelExport(rawRows, {
    exportSalt: "dry-run-export-salt:not-a-prod-secret",
    k: SUPPRESSION_K,
    timeCoarsening: "date",
  });
  const csv = panelRowsToCsv(exportResult.rows);

  return { rawRows, exportResult, csv, paidPayouts, completions: rawRows.length };
}

describe("feeder pipeline — end-to-end dry run (Phase-1 finish-line proof)", () => {
  it("runs verify → apply → settle → export and emits a clean anonymized dataset", async () => {
    const { exportResult, csv, paidPayouts, completions } = await runFeeder();

    // --- the money round-trip: every clean completion paid BOTH legs -----------
    // 12 completions × (base + auto-released bonus) = 24 payouts settled to paid.
    expect(completions).toBe(12);
    expect(paidPayouts).toBe(24);

    // --- k-anonymity: the rare {tier2, madurai} singleton is suppressed --------
    expect(exportResult.rows).toHaveLength(11);
    expect(exportResult.rows.every((r) => r.region !== "madurai")).toBe(true);
    expect(
      exportResult.rows.every((r) => r.region === "chennai" || r.region === "coimbatore"),
    ).toBe(true);
    expect(exportResult.manifest.k).toBe(SUPPRESSION_K);
    expect(exportResult.manifest.emittedRows).toBe(11);
    // The manifest carries NO suppression statistic (build #9): just parameters.
    expect(Object.keys(exportResult.manifest).sort()).toEqual(
      ["emittedRows", "k", "timeCoarsening", "version"].sort(),
    );

    // --- pseudonymization: attempt_ref is an HMAC, never the raw attempt id -----
    const rawAttemptIds = new Set(Array.from({ length: 12 }, (_, i) => `attempt_${i + 1}`));
    expect(exportResult.rows.every((r) => !rawAttemptIds.has(r.attemptRef))).toBe(true);
    expect(exportResult.rows.every((r) => /^[0-9a-f]{64}$/.test(r.attemptRef))).toBe(true);

    // --- no PII leaves the building: not in the rows, not in the CSV -----------
    const header = csv.split("\n")[0]!;
    expect(header).toContain("attempt_ref");
    expect(header).not.toContain("attempt_id");
    expect(header).not.toContain("participant");
    for (const needle of ["participant_", "senu_tok_", "phone", "vpa", "madurai"]) {
      expect(csv).not.toContain(needle);
    }
    // Every surviving row's age bucketed to the honest `unknown` band (no age col).
    expect(exportResult.rows.every((r) => r.ageBand === "unknown")).toBe(true);

    // --- emit the committed sample artifacts (what Sidira would receive) -------
    // Best-effort: the PROOF is the assertions above; the on-disk snapshot is a
    // bonus, so a read-only FS (some CI) must not fail the run.
    try {
      writeSampleArtifacts(csv, exportResult, {
        completions,
        emitted: exportResult.rows.length,
      });
    } catch (err) {
      console.warn(`[feeder dry-run] sample artifacts not written: ${String(err)}`);
    }
  });
});

/** Write the human-readable sample dataset + manifest + a dry-run note alongside
 * the package, so the repo carries a tangible, regenerable snapshot of the
 * hand-off. Deterministic content (fixed dates + fixed salt) keeps it stable. */
function writeSampleArtifacts(
  csv: string,
  exportResult: ReturnType<typeof buildPanelExport>,
  counts: { completions: number; emitted: number },
): void {
  const here = dirname(fileURLToPath(import.meta.url));
  const samplesDir = join(here, "..", "samples");
  mkdirSync(samplesDir, { recursive: true });

  writeFileSync(join(samplesDir, "sample-panel.csv"), csv, "utf8");
  writeFileSync(
    join(samplesDir, "sample-manifest.json"),
    `${JSON.stringify(exportResult.manifest, null, 2)}\n`,
    "utf8",
  );

  const suppressed = counts.completions - counts.emitted;
  const note = `# Senu → Sidira feeder dry run

> Generated by \`packages/core/test/feederPipeline.test.ts\`. Regenerate with
> \`pnpm --filter @senu/core test feederPipeline\`. Do not hand-edit.

This is the **Phase-1 finish-line proof**: the whole feeder loop, run in-process
against the real services, with no deployed infrastructure. It exists because the
literal milestone — *"Sidira ingests ≥1 clean anonymized dataset from a real
study"* — cannot be RUN until the founder-owned launch items are in place.

## What this proves (Senu's side, end to end)

\`\`\`
seed funded study
  → verifyCompletion()        HMAC-signed completion, the api.senulabs.ai/complete path
  → applyCompletion()         one-txn ledger post + base payout + auto-released bonus leg
  → processPayout()           created → processing (DevPayoutProvider stands in for RazorpayX)
  → applyTerminalTransition() processing → paid (UTR), ledger settled — BOTH legs
  → buildPanelExport()        k-anonymity + HMAC pseudonyms + age band + time coarsening
\`\`\`

Cohort of **${counts.completions}** clean completions → **${counts.emitted}** rows emitted,
**${suppressed}** suppressed by small-cell k-anonymity (k=${exportResult.manifest.k}).
Both payout legs settle: ${counts.completions} base + ${counts.completions} auto-released
bonus = ${counts.completions * 2} payouts driven to \`paid\`. The suppressed row was the
lone \`{tier2, madurai}\` participant — a rare demographic cell the privacy floor
removes so no one can be singled out.

\`sample-panel.csv\` is exactly what the hand-off ships: the \`token\` and
\`attempt_ref\` columns are HMAC PSEUDONYMS (never a raw id or the one-time
completion/payout token), plus bucketed demographics, behavioural + quality
signals, and a coarsened \`verified_at\`. No phone, VPA, raw completion/payout
token, participant id, or raw college name appears anywhere. \`sample-manifest.json\`
carries only export PARAMETERS — no suppression count (that would leak the
rare-cell structure).

### Coverage boundary — the DB read

This harness feeds \`buildPanelExport\` rows that MIRROR \`listRawPanelRows\`
(\`packages/db/src/repos/panelExportRepo.ts\`) — it does not execute that Drizzle
query (no Postgres in-process). The privacy-critical part of that read — that its
SELECT pulls ONLY minimized columns and never phone/VPA/enc-phone/token/raw
college — is covered separately by \`packages/db/test/panelExportRepo.test.ts\`,
which exercises the real repo and asserts the projected column set.

## What this does NOT prove — founder-gated, by design

The dry run substitutes every external dependency. Going live still needs:

- **Deploy** \`app\` / \`api\` / \`console\` on **senulabs.ai** (today the apex is a parked
  domain; the subdomains have no DNS, nothing is hosted).
- **RazorpayX KYC** + credentials (real UPI payouts; the state machine hard-fails
  in prod without them).
- **WhatsApp / Meta** business verification + auth-template approval (participant OTP).
- **Real TN students** via the concierge college onboarding.
- **The Sidira–Senu data agreement**, which fixes the FINAL ingest contract — the
  exact columns/format Sidira's sim engine consumes may differ from this sample
  until that is signed.

When those exist, this same loop runs against live infra and the real study; the
code path is already proven here.
`;
  writeFileSync(join(samplesDir, "DRY_RUN.md"), note, "utf8");
}
