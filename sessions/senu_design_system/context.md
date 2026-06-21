---
type: session
domain: senu_design_system
status: active
started: 2026-06-21
owner: ram-de
---

# Session: senu_design_system — design council → design system → product mock → build

## Goal
Draft a top-tier design system for Senu via a multi-skill design council, build it,
mock the product flow, get founder approval, then plan-eng-review → tickets → build.

## In Progress
- [ ] Product-flow mock build (delegated agent) → then FOUNDER APPROVAL GATE

## Completed
- [x] Design council (5 directions → 3 judges → synthesis). Winner: "Mela / The
      Festival Ledger" (101). → `design/system/COUNCIL.md`
- [x] Design system v1 built → `design/system/DESIGN.md` + `tokens.css`
      - Distinct Senu identity (sibling to Sidira, NOT inherit Reading Console)
      - Maroon #7A1F2B / Marigold #F2A516 (≤12%) / Verified-green #1B7A4B (money only)
      - Anek Tamil + Martian Mono; bilingual Tamil-primary on money/consent/CTA
      - Motion "settle then confirm", frequency-gated; Payout Seal hero moment
      - Lime quarantined to mark-tick + admin; refuse-list (§9)

## Next Steps (the loop)
1. Run design council → unified design system spec
2. Build the design system → `design/system/DESIGN.md` + tokens + living HTML styleguide
3. Build product-flow mock with the new design → `design/mock/` (participant PWA
   flow: onboarding → task list → task brief → completion + UPI payout → earnings;
   plus internal admin)
4. **[GATE] Founder approves the mock** (the one human gate)
5. gstack `/plan-eng-review` on the architecture
6. Create/refine tickets (build #3–#12 already exist; add design-system + UI tickets)
7. Start building tickets — on loop

## Key Context
- Parent session: `senu_design_mvp` (research + Phase-1 decision). Decision = build
  the internal data-feeder rig for Sidira, defer the marketplace. See `PLAN.md`.
- Two audiences: PARTICIPANTS = TN college students, mobile-first PWA, youthful +
  delightful + payment-trust; RESEARCHER/ADMIN (Phase 1 = internal operator only),
  desktop. Phase 1 is participant-PWA + internal admin (no researcher portal).
- Brand: Senu = செ•நு (Tamil for AI). India-native. Senu is a Sidira product →
  council must decide: distinct Senu identity vs inherit Sidira's "Reading Console".
  Lean = distinct identity, member of the Sidira family (audience is totally
  different from Sidira's researchers).
- Trust matters (real money / UPI payouts to students). Design must read as
  legit/safe, not a sketchy survey-for-cash app.

## Key Files
- `design/system/` — design system output (DESIGN.md, tokens, styleguide)
- `design/mock/` — product flow mock
- `research/NEED_RESEARCH.md`, `PLAN.md` — upstream context

## For my cofounder
Design-system + mock phase for Senu, run as an autonomous loop with one approval
gate at the mock. Council = multi-agent (impeccable / ui-ux-pro-max /
design-taste-frontend / design-motion-principles / Tamil-India-brand lens).
