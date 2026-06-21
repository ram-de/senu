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

## In Progress — approval-gate round 2 (founder approved direction, +3 requirements)
- [ ] English-first logo design (agent) → `design/brand/` (Se•nu wordmark + mark + variants)
- [ ] Mock rebuild (agent): English wordmark + separate-company money model
      (Sidira customer portal vs Senu platform admin + billing/cost-breakdown/revenue/money-flow)
- [ ] Re-present at gate → on approval: /plan-eng-review → tickets → build

## Domain: senulabs.ai PURCHASED (founder bought it directly, 2026-06-21)
Senu owns its own domain. **Standardize Senu-operated surfaces onto senulabs.ai**
(do this sweep across DESIGN.md + mock AFTER the study-type/arms mock pass lands):
- Participant app  → `app.senulabs.ai`  (founder-confirmed default)
- Senu platform admin → `admin.senulabs.ai`
- Task completion redirect → `senulabs.ai/complete`  (replaces `senu.sidira.ai`)
- Sidira customer portal → `customer.senulabs.ai`  (Senu operates it → Senu's domain)
- Only the data-export DESTINATION points back to Sidira ("→ your Sidira workspace")
Kills the current `app.sidira.ai/senu` + `admin.senu.app` + `senu.sidira.ai` mix
(co-mingling the separate-company model warns against). Possible friendlier consumer
domain (senu.in / senu.app) deferred to later.

## Data model clarified (founder Qs, spec v1.5 §7.4)
- Senu's product = verified-human PANEL + trust/quality/payment/compliance, NOT
  recording gameplay. Sidira owns Split the Loot → owns the behavioral data.
- Join model (default): Senu exports panel + quality + arm + token; Sidira joins to
  its own gameplay. Capture model (optional): task POSTs payload to Senu.
- Data-collection vs experiment = same export shape + arm column.
- TODO mock follow-up (after agent a6ee… lands): make the export/monitor payload
  preview show panel+quality+arm+token (join model), note "+ behavioral payload if
  capture mode" — don't imply Senu captures the gameplay.

## Gate round 3 (founder: "overall looks good" + 3 tweaks → applying)
- **Logo: remove the lime/green tick.** Wordmark "•" = solid maroon disc; mark all-maroon.
  Lime now ONLY the operator/admin live accent (not logo, not participant). Spec v1.4.
- **Discount codes** (#21): Senu operator creates (fixed $ or %), customer applies at
  Review; discount absorbed by Senu's fee (payouts + costs NEVER reduced). e.g. SIDIRA20
  20% → ₹100→₹80/completion, budget ₹20k→₹16k, payout ₹50 untouched.
- **Mode-A arm contract** (#20): shared URL can't tell A from B — the task RETURNS a
  declared `arm` field (values A,B) defined at design time; Senu validates + tags. Mock
  arms block fixed: one URL + declared arm field, not two identical-URL rows.
- Open Q: billing currency / FX (USD billing vs ₹ payouts). Spec §10.
- DONE + self-verified (renders read myself, not agent-reported):
  - Logo de-limed (0 #C8FF3D in design/brand/); all-maroon Se•nu, Option A.
  - Mock: discount frame G + Review apply (payout/compliance untouched), Mode-A
    one-URL + declared arm field, export = panel layer (token/demo/quality/arm).
    17 frames; 0 lime on participant, 0 maroon on desktop.
  - Committed: logo, mock, DESIGN v1.5 §7.4, PLAN North Star, #9/#20/#21/#22.
- AWAITING founder greenlight → then /plan-eng-review → ticket refine → build (loop).
- Open Q still parked: billing currency / FX (§10).

## Decisions locked (gate round 2)
- Logo = English-primary "Se•nu" (Tamil செ•நு secondary). DESIGN.md §1.1.
- Sidira is a SEPARATE company: 3 surfaces (participant · Sidira customer portal ·
  Senu platform admin), books never co-mingled. §7.
- Money: Sidira prepaid wallet → per-completion charge (payout+costs+Senu fee) →
  Senu revenue ledger. Illustrative ₹50+₹8+₹42=₹100/completion. §7.2.
- Business-money (Sidira balance, Senu revenue) renders INK; payout-green stays
  sacred to participant money only.
- Tickets: #18 billing/charging, #19 portal split, #17 updated (fund & launch).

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
