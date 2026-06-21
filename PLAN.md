# Senu — Phase 1 Plan: The Data-Feeder Rig

> Decision (2026-06-21, office-hours diagnostic): build the **internal
> data-feeder rig** for Sidira first. Defer the researcher-facing marketplace
> (self-serve portal, AI Task Builder, reputation system) until Sidira is fed
> AND an external buyer is validated. Source research: `research/NEED_RESEARCH.md`.
> Session: `sessions/senu_design_mvp/context.md`.

## The wedge

**Anchor customer = Sidira.** Senu's job in Phase 1 is to produce clean,
real-human behavioral datasets from Tamil Nadu college students that Sidira can
ingest to test its simulation engine — replacing the founder's hand-rolled games
+ friends-and-family recruiting.

**Why this and not the marketplace:** the verified-research killers (Besample
already selling to the academic gap; AI labs build data in-house) live entirely
on the researcher/marketplace side. The feeder avoids them — the buyer is
in-house. The feeder is also the durable moat (India-native supply: recruiting,
UPI payouts, task-running, effort/quality detection); the deferred parts are the
unproven, competitive, commoditizing layer.

## In scope (Phase 1)

1. **Participant onboarding** — mobile-first PWA: phone OTP → college details →
   UPI ID. DPDP consent + 18+ gate at signup.
2. **Task runner (BYO-task mode)** — route participants to existing tasks
   (decisionlab.click, Split the Loot) with `?participant_id=TOKEN`; completion
   authorized by a **server-to-server HMAC webhook** to `api.senulabs.ai/complete`
   (the client redirect/postMessage is UX-only — see ARCHITECTURE.md A1).
3. **2–3 seed behavioral tasks** — reuse existing validated games; no new task
   authoring tooling.
4. **Razorpay UPI payouts (base pay)** — instant base payout on verified
   completion. Payout records captured for TDS.
5. **Quality/effort layer (minimal)** — completion-time floor (≥80% expected) +
   embedded attention checks + too-fast-response flag. (Full bonus-scoring engine
   is Phase 1.5.)
6. **TN recruiting (concierge)** — onboard 1–2 design-partner colleges via
   placement-cell / NSS institutional link (auto-tag at trust tier). Campus
   ambassador referral as the growth loop.
7. **Data export → Sidira** — anonymized JSON/CSV pipeline; behavioral payload +
   demographic bucket, identity stripped. This is the actual deliverable.
8. **Admin dashboard (internal)** — completions, quality flags, payout status,
   dataset download. Single-operator, not a customer portal.
9. **Fraud/identity baseline** — phone-number uniqueness, one-completion-per-task,
   device fingerprint.
10. **Compliance baseline** — DPDP consent record + anonymization-for-export;
    TDS-ready payout ledger.

## Explicitly deferred (NOT Phase 1)

- Researcher self-serve signup, wallet top-up, study-creation UI
- AI Task Builder (intent → task)
- Reputation marketplace + audience-targeting filters
- Template library tooling, outcome-based pay, dataset marketplace
- Anything whose only consumer is an external researcher

> Gate for any deferred item pulled forward: "Does Sidira need it to get fed?"
> If no → stays deferred.

## North Star (Phase 2+ — the foundry, NOT now)

The unicorn version: Senu graduates from **panel-as-a-service** (customer brings the
task; Senu supplies verified subjects + trust + payment — Phase 1) to a **behavioral-
data foundry** (customer **describes the data/intent they want** → Senu **designs the
game/puzzle/survey, runs it on its panel, captures everything, and delivers a clean
non-WEIRD dataset**). Senu then owns task design + subjects + capture + delivery — high
margin, real moat. This is the "best case unicorn" from the founding brief; the
"data-feeder for Sidira" is the worst case we're building first.

Staged ladder (each rung earns the next):
1. **Now** — BYO task, panel-as-a-service (feed Sidira; join model, DESIGN.md §7.4).
2. **Template library** — a few *validated* parameterized instruments (trust/dictator
   game, reaction/attention, simple surveys) the customer configures. Low validity risk.
3. **AI Task Builder** — intent in natural language → LLM-assisted design on top of the
   validated library → researcher-in-the-loop approval → Senu builds/runs/captures.
4. **Full foundry** — "describe the data you want → get a validated non-WEIRD dataset."

Why deferred, not wrong: Phase-1 customer (Sidira) **owns its tasks**, so BYO is the
right wedge; and the hard part is task **validity** (bad design = garbage data) — which
is *Sidira's* core expertise (anchor customer doubles as task-design R&D partner). Pull
forward only on validated external demand (#15).

Two decisions the foundry forces (revisit then, not now):
- **Data ownership / IP** — when Senu builds + captures, who owns the dataset? Selling
  the same non-WEIRD dataset to *multiple* buyers (a data **product**) is where the moat
  + margin live. Decide deliberately.
- **Heavier compliance** — capture-mode routes all behavioral data through Senu, so
  DPDP/consent/anonymization sit on Senu (vs join-mode, where gameplay stays with the
  customer). See #12/#14.

## The 3 validation assignments (do in parallel with the build)

These are the riskiest unverified assumptions from the research. Treat as
real-world homework, not desk research:

1. **Pricing/quality pilot** — run a live micro-pilot on TN students at 2–3 pay
   levels; measure effort/fraud vs payout. Resolves the ₹30–50 (≈$7.20/hr,
   below Prolific's $8 floor) question with data, not a guess.
2. **DPDP + TDS legal read** — confirm consent/data-fiduciary/anonymization-for-
   export obligations and UPI-payout TDS withholding. Sizes the compliance cost
   that the margin story depends on.
3. **External-buyer discovery (lightweight)** — 2–3 conversations with academic /
   product-research buyers to test buy-vs-build BEFORE investing in any
   marketplace surface. Sidira remains the Phase-1 customer regardless.

## Success criteria (Phase 1 done)

- A real cohort of verified TN students completes ≥1 task and is paid via UPI.
- Sidira ingests ≥1 clean, anonymized behavioral dataset and uses it to test the
  simulation engine.
- Per-completion supply-side cost + quality metrics are known (feeds the pricing
  pilot and any future external pricing).

## Open questions carried forward

- Bonus release: auto vs manual review window (defer to Phase 1.5 with bonus engine)
- Onboarding friction vs signal (institutional link Day 1 sidesteps most of it)
- Task preview before commit (low priority for internal feeder)

## Stack (updated by /plan-eng-review 2026-06-21 — see ARCHITECTURE.md)

pnpm + turbo monorepo: `apps/pwa` (participant PWA) + `apps/console` (internal
operator). Next.js + Postgres (Supabase). **Auth: WhatsApp Cloud API OTP** at launch
(custom flow via Supabase send-hook; SMS/DLT deferred fallback) — NOT plain Supabase
phone-SMS OTP. **Payouts: RazorpayX Payouts** to UPI/fund accounts (async state
machine; NOT Razorpay Route). Redis/queue for payout + completion processing. Hosted
on **`senulabs.ai`** (`app` / `console` / `api`). Claude API NOT needed in Phase 1
(no AI Task Builder).
