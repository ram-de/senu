# Senu — Architecture Decisions (Phase 1)

Source: `/plan-eng-review` 2026-06-21 (two-reviewer: Claude + codex outside voice).
Canonical product scope: `PLAN.md`. Canonical design: `design/system/DESIGN.md`.
Full product vision (Phase 2 spec): `design/mock/index.html`.

## Phase split (the headline decision)

Both reviewers independently recommended shipping a **lean data-feeder first** and
deferring the marketplace back office. Founder agreed (reversed an initial full-build
call). The mock is not discarded — it is the **Phase-2 spec**.

```
PHASE 1 — LEAN FEEDER (ship fast, prove with 1 real Sidira study)
  participant PWA (WhatsApp OTP → college → UPI → DPDP consent/18+)
  tokenized BYO-task runner + in-app overlay (FIRST-PARTY iframe only)
  S2S HMAC completion webhook + verification
  RazorpayX payout (async state machine) + reconciliation + idempotency
  quality/effort gating + fraud baseline (cash-grade)
  ONE internal operator console (study via seed/admin config, monitor, payout, export)
  DPDP compliance (consent + versioning, anonymize-for-export, small-cell suppression)
  payout/cost ledger (double-entry, books needed for reconciliation + TDS only)
  data export contract (versioned, stateful)

PHASE 2 — MARKETPLACE BACK OFFICE (only after Sidira ingests real data / external buyer)
  customer.senulabs.ai portal: wallet top-up, self-serve study builder, fund & launch
  discount-code engine
  revenue ledger + platform-fee accrual + per-completion charging (3-book separation)
  full Mode A/B blinding productization + de-blinding ceremony
  third-party BYO redirect+completion-code tier
  hard cross-company tenancy wall (separate schema/project, audit, export approvals)
```

> Phase-1 collapses to a SINGLE internal console, so the "separate-company data wall"
> is a Phase-2 concern (codex P0#5): in Phase 1 Sidira and Senu are the same operating
> team — we do not build a fake tenancy boundary. We DO keep the books logically
> separate in the ledger so Phase 2 is additive.

## Architecture decisions

| # | Decision | Choice |
|---|----------|--------|
| A1 | First-party completion trust | **S2S HMAC webhook is the ONLY payout/data authority.** Task backend (Split the Loot) POSTs `{attempt_id, token, arm, attention, duration, payload_checksum, nonce}` HMAC-SHA256 signed to `api.senulabs.ai/complete`. Browser `postMessage`/redirect are UX-only and can never pay or write a row. |
| A2 | Participant OTP channel | **WhatsApp Cloud API OTP at launch** (custom OTP via Supabase send-hook → WhatsApp auth-template). SMS/MSG91+DLT deferred as fallback. NOTE: WhatsApp also needs Meta business verification + template approval — start that on day 1 (it is a lead-time item too). |
| A3 | Billing currency / FX | **₹ end-to-end, single-currency ledger, zero FX.** Schema stores a `currency` code (default INR) so multi-currency is a later additive change, not a migration. |
| A4 | Money ledger | **Double-entry immutable journal**, derived+cached balances. All money mutations go through one `ledger.post()`; Σdebits == Σcredits invariant enforced in code + test. Phase 1 books: cash / payout / cost. Customer + revenue books are Phase 2. |
| A5 | App structure | **pnpm + turbo monorepo:** `apps/pwa` (participant) + `apps/console` (internal operator; customer portal is a Phase-2 app) + `packages/{db,core,ui}`. Subdomain routing via middleware. |
| A6 | Payout idempotency | Every RazorpayX payout keyed by **completion-token as idempotency key** — a retry/replay never double-pays. |
| A7 | Export anonymization | One-way transform: drop PII, k-anonymity demographic buckets, salted-hash join token, **small-cell suppression**. Gated behind the DPDP consent record + a written Sidira–Senu data agreement. |

## Codex hardening — dispositions (P0/P1 findings folded in)

- **#3 RazorpayX is a launch blocker, not plumbing** → payout is an async **state machine**
  `approved → processing → paid | failed | reversed`, confirmed by webhook/UTR. The
  "paid the moment you finish" promise resolves on UTR, not on completion. UI + ledger
  must show all states. RazorpayX account **activation + KYC** is a day-1 unblocker.
- **#4 WhatsApp custom flow + Meta verification lead time** → see A2; provider-unblockers ticket.
- **#9 SPEC BUG: Razorpay Route ≠ payouts** → participant cash-out is **RazorpayX Payouts**
  to contacts/fund accounts. Route (splitting *incoming* payments) is the wrong model.
  DESIGN.md §7.2 wording fixed.
- **#7 join-model re-identification** → the export token is a re-id bridge; needs
  consent versioning, retention/deletion/revocation, export minimization, small-cell
  suppression, and a **written Sidira–Senu data agreement** (data-fiduciary/processor roles).
- **#8 fraud is cash-grade** → beyond phone-uniqueness + device fingerprint + min-time:
  add **UPI/VPA uniqueness**, payout-name mismatch handling, device/IP velocity, referral-
  abuse controls, per-college anomaly detection, manual review queue, idempotent payout holds.
- **#10 tax position** → TDS on payouts, GST on (Phase-2) platform fee, intercompany billing
  treatment are a **legal read** (ticket #14), not "TDS-ready ledger" hand-waving.
- **#12 overlay** → a web PWA cannot reliably overlay arbitrary third-party origins
  (CSP/X-Frame-Options). Phase 1 = **first-party iframe only**; third-party redirect-first
  is Phase 2.
- **#13 SPEC BUG: domain** → standardize on **senulabs.ai** everywhere; PLAN.md stale
  `senu.sidira.ai` fixed. Decide before WhatsApp/RazorpayX KYC/DPDP notices/redirect allowlists.
- **#14 export contract** → versioned schema, attempt states, rejected rows, payout states,
  consent version, token lifecycle, export snapshots, reproducibility (ticket #9).

## Sequencing (codex sequencing fix, adopted)

```
0. UNBLOCKERS (day 1, parallel, calendar-bound)  ── new ticket
   RazorpayX activation + KYC · WhatsApp Business verification + templates
   · domain/DNS on senulabs.ai · DPDP + TDS legal read · Sidira–Senu data agreement
1. Split the Loot ↔ Senu HMAC webhook contract (with Sidira/decisionlab.click)
2. Participant PWA onboarding (WhatsApp OTP → college → UPI → consent)
3. Token issuance + task runner overlay (first-party) + verifyCompletion()
4. RazorpayX payout state machine + reconciliation + payout/cost ledger
5. Quality/effort gating + fraud baseline
6. Internal operator console: 1 hardcoded Sidira study · monitor · payout · export
7. Export pipeline (anonymize, versioned contract) → Sidira
   ── ship, run a real cohort, ingest real data ──
   THEN Phase 2 (portal/wallet/discounts/revenue ledger/builder)
```

## Test contract (build tests WITH each feature)

- `verifyCompletion()` [→E2E]: valid HMAC pays; bad sig / replayed token / missing
  payload / too-fast / one-per-task dup / device·phone·VPA dup all reject.
- `ledger.post()` [unit]: charge/payout/discount keep Σdebits==Σcredits; payout never
  touches a co-mingled book.
- payout idempotency [→E2E]: same token twice = one payout; replay safe across states.
- budget cap [→E2E, Phase 2]: stop charging at study budget.
- onboarding [→E2E]: OTP → college → UPI → consent → 18+ gate.
- export [→E2E]: consent-gated, assert NO raw PII in output, small-cell suppressed.

## NOT in scope (Phase 1) — deferred with rationale

- Customer portal / wallet / self-serve study builder — Sidira == operating team in P1.
- Discount-code engine — no external billing counterparty yet.
- Revenue ledger + per-completion charging + 3-book separation — Phase 2 billing.
- Full Mode A/B blinding UI + de-blinding ceremony — pass arm labels through for the
  Sidira-owned task in P1.
- Third-party BYO redirect+code completion tier — first-party only in P1.
- Hard cross-company tenancy wall — single internal console in P1.
- SMS/DLT OTP — WhatsApp-first; SMS is the fallback after DLT clears.
