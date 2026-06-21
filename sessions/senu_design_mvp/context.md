---
type: session
domain: senu_design_mvp
status: active
started: 2026-06-21
owner: ram-de
---

# Session: senu_design_mvp — research the need + plan the Senu MVP

## Goal
Validate the need for Senu (India-native behavioral-data marketplace) with real
research, then plan a Phase-1 MVP — using gstack skills for the planning passes.

## In Progress
- [ ] Merge the docs PR (session + research + PLAN) to main
- [ ] Backend redeploy reminder N/A (senu has no backend yet)

## Completed
- [x] Market/need research (deep-research workflow, 28 sources, 22 verified
      claims) → `research/NEED_RESEARCH.md`
- [x] gstack `/office-hours` founder-mode diagnostic → DECISION: build the
      data-feeder rig (Option 1), defer the marketplace → `PLAN.md`
- [x] Phase-1 backlog cut as GitHub issues: epic #2, build #3–#12,
      validation #13–#15 (ram-de/senu)

## Next Steps
1. Start build on #3 (onboarding PWA) + #4 (task runner) — the critical path
2. Run validation homework in parallel: #13 pricing pilot, #14 DPDP/TDS legal,
   #15 buyer discovery
3. (later) gstack `/plan-eng-review` on the architecture once the build branch starts
4. Revisit marketplace ONLY when Sidira is fed AND an external buyer is validated

## Decision (office-hours, 2026-06-21)
- **Build Option 1: the internal data-feeder rig for Sidira.** Defer researcher
  self-serve / AI Task Builder / reputation marketplace.
- Rationale: anchor customer = Sidira (only proven demand); the research killers
  (Besample, build-vs-buy) live only on the marketplace side; the feeder IS the
  supply-side moat and is not throwaway. Full reasoning in `PLAN.md`.
- Gate for pulling deferred work forward: "Does Sidira need it to get fed?"

## Research verdict (2026-06-21)
- Need is REAL on science/demand + Prolific-gap; PARTIAL on AI-buyer.
- WEIRD gap well-documented & persistent (96% Western historically; still 67.6%
  Western 2021–23). Prolific = OECD-only, India "small pop" tier, no UPI: CONFIRMED.
- **Competitor to beat = Besample** ($1.1M raised, "research beyond the West",
  ~42 non-WEIRD countries). Karya (India AI-data, nonprofit) = adjacent, validates
  market. OpenAI IndQA proves AI demand BUT labs build in-house (build-vs-buy risk).
- **Strongest wedge:** India-native behavioral-sample recruitment (UPI + regional
  targeting at ~1/4 Prolific cost) for academic + product/UX researchers; AI-eval
  data = upside, not foundation.
- **3 riskiest assumptions:** (1) ₹30–50 (~$7.20/hr, BELOW Prolific's $8 floor)
  recruits thoughtful low-fraud play — UNVERIFIED; (2) labs BUY vs build —
  least-proven; (3) ₹150 charge + 67–80% margin survive DPDP/TDS — UNVERIFIED.
- Evidence GAPS (not clean bills): supply economics (Q5), unit economics (Q6),
  DPDP/TDS regulation (Q7) — all need follow-up before committing the build.

## Key Files
- `sessions/senu_design_mvp/context.md` — this session
- `research/` — research findings (to be created)
- (parent context prompt pasted by founder — see Key Context)

## Key Context

### Origin
- Need came from Sidira: to test Sidira's simulation engine we need real human
  behavioral data. To bootstrap data, founder built "Split the Loot" and sent it
  to friends & family. Insight: **the data-collection itself can be a product.**
- Worst case: Senu is a data feeder for Sidira. Best case: standalone platform
  solving data needs for AI/product companies.

### What Senu is
- செ•நு / செயற்கை நுண்ணறிவு (Tamil for "Artificial Intelligence").
- Two-sided **behavioral intelligence marketplace**: researchers state intent →
  Senu maps to a task; participants (TN college students first) play 5-min tasks
  and get paid via UPI.
- Promise to researchers: "Tell us what you want to know about humans. We'll
  handle everything else." Promise to participants: "Play, think, explore — get
  paid fairly."

### Thesis / wedge
- 90%+ of behavioral data is WEIRD (Western). No platform collects game/task
  behavioral data from Indian demographics.
- Prolific = global leader, thin India coverage, no UPI, no regional targeting.
- Claimed cost edge: ~1/4 the cost of Prolific; pay students ₹30–50/task.
- Differentiators: AI Task Builder (Claude-powered intent→task), multi-layer
  incentive architecture (base + effort-bonus to ensure thoughtful play),
  India-native supply (UPI payouts, TN college verification).

### Incentive architecture (core innovation)
- Mode A performance-based: ₹30 base (guaranteed) + ₹20 bonus (effort-based,
  computed server-side T+1, invisible during task).
- Mode B flat fee (when bonus would distort the behavior measured).
- Mode C outcome-based (when performance IS the research variable).
- Incentive mode = a **research design parameter**, surfaced in study creation.

### Supply / verification (India-native)
- Phase 1 = Tamil Nadu college students (Anna Univ portal etc).
- Verification tiers: Basic (phone OTP + ID photo) → Verified (roll number /
  DigiLocker) → Ambassador (campus referral). Institutional partnership track
  (placement cell / NSS) = recommended Day-1 onboarding.
- Indian colleges don't issue student emails → use India-native identity signals.

### Stack (from context prompt)
- FE React (researcher web desktop-first; participant mobile-first PWA).
- BE Node/Express or Hono; Postgres via Supabase; Redis queues; Supabase Auth
  (phone OTP / email). Razorpay Payouts (UPI) + Payment GW. Claude API for Task
  Builder. MSG91/Twilio + SendGrid. Vercel + Railway/Render.

### Monetization
- ₹150/completion charged; ₹30–50 to participant; ~₹100–120 Senu margin (67–80%).
- Plus subscriptions, premium audience, dataset marketplace, AI builder fee,
  white-label.

### Existing assets
- decisionlab.click (live behavioral game platform — first BYO task).
- Validated stat framework (A/A, permutation, Spearman) reusable for task QA.
- senu.sidira.ai subdomain ready. sidira.ai parent brand (Senu = Sidira product
  initially).

### Roadmap (founder's draft)
- Phase 1 (0–3mo): participant onboarding, 3 templates, BYO task mode, Razorpay
  base payouts, basic dashboards, first 3 studies with design-partner colleges.
- Phase 2 (3–6mo): self-serve, AI Task Builder, base+bonus incentive, reputation,
  audience targeting, 10+ templates, analytics.
- Phase 3 (6–12mo): pan-India, longitudinal, dataset marketplace, outcome pay,
  researcher API, white-label.

### Open design questions (founder listed 8)
onboarding friction; researcher prepay vs invoice; bonus auto vs manual review;
AI builder full-auto vs review; reputation visible vs hidden; task preview;
oversubscription handling; longitudinal re-consent.

### Decisions this session
- Session + planning artifacts live in the **senu repo** (not sidira-simulator).
- Repo rule: PR-and-merge only (see CLAUDE.md) → docs land via PR, not direct to main.
- Approach: **research first, then plan.**

## For my cofounder
This is the kickoff session for Senu (the data-collection product spun out of the
Sidira data need). Full product context prompt was pasted by the founder; the
distilled version is in Key Context above. We're doing market/need research first,
then planning the Phase-1 MVP with gstack `/office-hours` + `/plan-eng-review`.
Research output lands in `research/`; the MVP plan in `PLAN.md`. All via PR.
