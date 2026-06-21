# Senu — Flow Board Mock · Notes & Self-Review

> Single self-contained file: `design/mock/index.html`. No build step, no
> frameworks. Tokens pasted verbatim from `tokens.css` into `:root`. Fonts via
> Google Fonts (Anek Tamil 400–700 · Martian Mono 400/500 · Mukta Malar 400/500
> as Tamil-prose fallback). Open `index.html` directly in a browser.
>
> **v1.1 (2026-06-21):** two founder-requested revisions. (1) **English is now the
> default; Tamil is opt-in** (DESIGN.md §3 language rule v1.1) — the participant
> board renders clean English, with a "English / தமிழ்" choice on the splash and a
> toggle in Profile, plus one illustrative Tamil-mode inset. (2) **Operator console
> — experiment onboarding** added (DESIGN.md §7.1): Studies list → Onboard
> experiment (BYO task) → Study monitor, using "Split the Loot" as the worked
> example.
>
> **v1.1a (post-revision founder-alignment edits):** (3) **Step-07 "Playing" rebuilt
> as the in-app browser overlay** (DESIGN.md §8.1) — answers "does the user leave
> Senu?": the decisionlab.click game runs *inside* a Senu-branded overlay (Senu
> header + timer + "PROGRESS SAVED BY SENU" footer); completion is server-verified on
> return, never page-trusted. (4) **Operator "Launch study" CTA recolored maroon→ink**
> to keep the admin quarantine pure (refuse-list §9 bans maroon in admin); maroon now
> appears in ZERO operator elements.
>
> **v1.2 (2026-06-21 — separate-company money model + English-first wordmark):** two
> structural revisions tracking DESIGN.md §1.1 / §7 / §7.1 / §7.2. (5) **English-first
> wordmark everywhere.** The primary lockup on the splash and the board header is now
> Latin **"Se•nu"** (Anek 700) with the struck-disc "•" + 2px lime tick; Tamil **"செ•நு"**
> survives only as a small secondary/bilingual touch (splash secondary line, header
> inset). The "ஒரு Sidira தயாரிப்பு · A Sidira product" brand line is unchanged.
> (6) **The single "operator console" was split into TWO labeled surfaces** — because
> **Sidira and Senu are separate companies** (money flows Sidira → Senu → participants,
> three never-co-mingled ledgers). The prior console wrongly conflated the customer
> (Sidira) and the platform (Senu). It is now **Customer portal — Sidira** (wallet ·
> studies · onboard with fund-&-launch · monitor) and **Platform admin — Senu**
> (revenue/platform-fee ledger · payouts & fraud), with a **money-flow explainer**
> panel between them. Two new desktop screens (customer wallet, Senu revenue ledger).
> **No screen shows a Sidira study budget and Senu platform revenue in the same view.**
>
> **v1.3 (2026-06-21 — study-type / experiment-arm / blinding model):** surgical
> additions to three operator frames per DESIGN.md §7.1 / §7.3 / §8.1. **Not every
> study is an A/B test.** (7) **Onboard experiment** now carries a **Study type**
> selector (segmented **Data collection · Experiment**, Experiment selected; helper
> "Most studies are data collection. Experiments compare 2+ arms"), a **"Who assigns
> the arm?"** selector (**Task (Mode A) · Senu (Mode B)**, Mode A selected; helper
> "Split the Loot randomizes internally and reports the arm back — Senu just records
> it"), and a blinded **Arms** mini-block: two neutral **Arm A / Arm B** arms, each
> wired to the *same* `decisionlab.click/game/split-the-loot` URL (arm reported by the
> task), **split: task-controlled** (no editable % in Mode A), and a **🔒 blinded** note
> "only you hold which arm is control vs treatment." (8) **Study monitor de-blinded:**
> the hardcoded **Control / Treatment** column + rail filter are replaced with blinded
> **Arm A / Arm B** assignment counts — an **arm-balance bar** (Arm A · 64 / Arm B · 64,
> 50/50) + a note "Arms blinded — Senu sees assignment balance, not meaning. Only Sidira
> de-blinds." The fraud drawer reads **arm: B · blinded**; the anonymized export payload
> is tagged **`"arm": "B"`** (not `condition: treatment`); export note says rows are
> **tagged by arm**. The KPI spend strip + export button are unchanged. (9) **Studies
> list** gains a **TYPE** badge per study — **Experiment · 2 arms** (Split the Loot,
> Anchor & Adjust, Mock Checkout A/B) vs **Data collection · no arms** (Reaction
> Baseline) — to make the distinction visible. The Senu-side monitor **never prints
> "Treatment"/"Control"** — only "Arm A/B" — keeping blinding visually honest.
>
> **v1.4 (2026-06-21 — lime-free wordmark · discount codes · Mode-A declared-arm fix):**
> three surgical revisions tracking the UPDATED DESIGN.md §1.1 / §7 / §7.1 / §7.2 / §7.3.
> (10) **The lime tick is removed from the wordmark dot (founder: "don't like the green
> thing on the logo").** Both the splash "Se•nu" `.mark-dot`, the splash aperture-dot, and
> the board-header `.mark-dot` are now a **solid maroon `#7A1F2B` disc** (keeping the
> maroon struck-disc strike, dropping the `#C8FF3D` `::after` tick). After this, lime
> appears **only** as the operator/admin live/active accent — never on the wordmark or any
> participant surface. (11) **Discount codes (§7.2).** (a) A NEW **Platform admin — Senu**
> screen (frame **G**, `admin.senulabs.ai/discounts`): a near-monochrome hairline
> "Discount codes" manager — columns **CODE · TYPE (Fixed / %) · VALUE · SCOPE · EXPIRY ·
> USES** with two example rows (`SIDIRA20` · % · 20% · Sidira · 2026-12-31 · 3/∞ ;
> `LAUNCH500` · Fixed · ₹500 · All · — · 12) + a **"+ New code"** ink button (lime "+");
> tnum, 4px radius, lime live-accent, **NO maroon**. "Discount codes" is also added to the
> platform-admin rail on frames E/F. (b) The customer-portal **Review, fund & launch** step
> gains an **"Apply discount code"** field showing `SIDIRA20` (20% off) **applied**: the
> per-completion price **₹100 → ₹80** — the ₹20 discount is **absorbed by the Senu fee
> ₹42 → ₹22**, while **participant payout ₹50 + payment/compliance ₹8 stay UNCHANGED**;
> budget **₹20,000 → ₹16,000** (− ₹4,000); held against balance **₹1,20,000 → ₹1,04,000**;
> one-line note "Discount applies to Senu's platform fee — participant payouts are never
> reduced." Ink "Fund & launch study" CTA kept. (12) **Mode-A arms block fixed (founder
> caught this).** The Onboard "Experiment arms" card previously showed TWO arm rows (Arm A /
> Arm B) on the **same** `decisionlab.click/game/split-the-loot` URL — wrongly implying the
> URL distinguishes the arms. In Mode A it does not; the **returned value** does. Replaced
> with **one task URL** + an **"Arm reporting (declared)"** sub-block: a **field name**
> input (`arm`) and an **allowed values** input (`A , B`), each value mapped to an arm slot
> (Arm A ← `A`, Arm B ← `B`), helper "Split the Loot randomizes internally and returns this
> field on completion (e.g. `…/complete?token=…&arm=B`) so Senu can tell A from B. Senu
> validates the value against this list and tags the row." The **🔒 blinded** note and the
> **split: task-controlled** (no editable %) line are kept. The Study monitor's blinded
> Arm A / Arm B balance view is unchanged and consistent (its arm values = the declared
> A/B).

## Layout

A **flow board** on a neutral `#2a2724` page so the warm app surfaces pop. Header
band carries the **Se•nu** wordmark (English-first, struck-disc "•" + 2px lime tick)
with a small Tamil **செ•நு** secondary inset, the one-paragraph product context, and a
color-rule legend. Participant screens render as ~318px phone frames (rounded bezel,
notch, status bar) in flow order, wrapping into rows with caption + step number under
each and an arrow connector between consecutive screens. A **language opt-in inset**
sits after the participant flow (English-default vs Tamil-mode mini-cards).

Below that, the desktop work is split into **TWO labeled surfaces** (DESIGN.md §7 —
Sidira and Senu are separate companies), each a ~1280px instrument frame:

- **Customer portal — Sidira** (what the customer logs into): **Account & wallet ·
  Studies · Onboard experiment (Review, fund & launch) · Study monitor.**
- a compact **money-flow explainer** panel (Sidira → Senu → Participant).
- **Platform admin — Senu** (what the Senu operator logs into): **Revenue /
  platform-fee ledger · Payouts & fraud.**

Money flows one way — **Sidira (customer) pays → Senu (platform) earns the spread →
participants get paid** — across **three separate ledgers**. No frame shows a Sidira
study budget and Senu platform revenue in the same view.

## Screens

**Participant flow (in order):**

1. **Splash / brand** — **Se•nu** wordmark in maroon Anek 700 (English-first;
   struck-disc "•" + lime tick), a small Tamil **செ•நு** secondary line, aperture-dot,
   **English tagline** ("5 minutes. Real money. / Paid to your UPI the moment you
   finish."), a small **"English / தமிழ்" language choice (English selected by
   default)**, and the "ஒரு Sidira தயாரிப்பு · A Sidira product" footer lockup (brand
   line, bilingual in both modes).
2. **Phone OTP** — six Martian-Mono coin-slot cells (one maroon focus ring + caret),
   resend timer (tnum), Supabase-Auth trust line, maroon header band. Document-grade.
3. **College details** — college name · type · degree/year · city. Sunk inset wells,
   hairline depth, no shadows. 3-of-3 onboarding eyebrow.
4. **UPI ID + consent** — live-validated handle with green validation tick (brief-
   mandated), **English "Your money comes here"** reassurance, Razorpay-secured lock
   badge, 18+/DPDP consent checkbox, **English "Finish & start earning" CTA**. Sober.
5. **Task list / browse** — 3 varied task cards (Trust Game [done, green stamp] ·
   Pattern Puzzle · Mock Checkout) + a 4th skeleton (low-network law). One soft
   shadow per card, marigold ₹ payout pills, **English titles + subtitles**, time
   chips. Sticky bottom nav (Tasks/Earnings/Profile) + persistent green balance bar.
   Streak pill.
6. **Task brief** — Mock Checkout expanded; the card "grew" into the header
   (continuity). ₹30 base + up to ₹20 bonus breakdown, numbered steps, **maroon
   "Start · ~5 min" pill CTA (English)**.
7. **Playing (placeholder)** — calm coral timer ring (tnum), "Task in progress…",
   marigold edge filling. BYO-task redirect; Senu just waits, no game chrome.
8. **Completion + Payout receipt (HERO)** — 4px sharp corners, perforated top edge,
   white card, animated verified-green circular SEAL (scale 1.15→1, 280ms
   ease-out-quint), ₹50 in Anek 700 that counts up once, **English "Paid to your UPI"**
   (payout-seal green) + masked VPA `ananya@okh••• HDFC`, UTR in Martian Mono,
   timestamp, Sidira + UPI/Razorpay lockup, "↻ replay seal" button. Reads as a bank
   receipt.
9. **Earnings / passbook** — ledger-TAPE: running tnum total (₹240) at the head
   (**English "Total earned"**), stacked green-sealed paid rows (each with task · date ·
   UTR · +₹ amount), marigold streak glow-ring. Reads as a bank passbook, not a
   scoreboard.
10. **Profile** — name · college · maroon Verified-tier badge · UPI on file (masked)
    · phone (masked) · DPDP record link · **English / தமிழ் language toggle (English
    selected by default)**.

**Language opt-in inset** (illustrative, between participant flow and operator console):
shows "English is the default" with side-by-side **Default·English** vs **Opt-in·தமிழ்**
mini task-list headers — the one permitted Tamil-mode variant, demonstrating that Tamil
is a choice, never forced.

**Customer portal — Sidira (desktop; what the customer logs into — its money, its
studies, its data; never Senu's revenue):**

11. **Account & wallet (A · NEW)** — Sidira's money view. Prepaid **available balance
    ₹1,20,000** in INK (business money, not payout-green), with held-vs-free split, an
    ink **"Add funds"** affordance (lime "+"), a **recent top-ups** table (NEFT/UPI),
    and an **invoices & statements** list (↧ PDF). Rail note + footnote both state the
    Senu platform fee is **never shown on this surface**. Illustrative — pricing gated.
12. **Studies list (B)** — Sidira's *own* studies (Split the Loot = Active · Anchor &
    Adjust = Draft · Mock Checkout A/B + Reaction Baseline = Completed), with a **TYPE
    badge** (**Experiment · 2 arms** vs **Data collection · no arms** — Reaction Baseline
    is the data-collection example), status, completions/target, **spent / budget** (the
    all-in charge, e.g. ₹12,800 / ₹20,000 — not the payout alone, never Senu's fee),
    updated. Lime status dot on the active row. Header shows "₹20,000 held". **"+ New
    study"** button (dark-ink fill). Type badges are ink/hairline, no fill (admin
    quarantine).
13. **Onboard experiment (C)** — the create flow for "Split the Loot": Basics (incl. a
    **Study type** segmented selector **Data collection · Experiment**, Experiment
    selected) · **Task source = Bring Your Own Task** (URL
    `decisionlab.click/game/split-the-loot`, auto-wired `?participant_id=SENU_TOKEN` +
    completion redirect, lime token highlights, "Test link"); an **Experiment arms**
    card — **"Who assigns the arm?"** (**Task (Mode A) · Senu (Mode B)**, Mode A
    selected; "Split the Loot randomizes internally and reports the arm back — Senu just
    records it") + a blinded **Arms** mini-block (two neutral **Arm A / Arm B**, each
    wired to the *same* task URL with the arm reported by the task, **split:
    task-controlled** — no editable % in Mode A — and a **🔒 blinded** note "only you hold
    which arm is control vs treatment"); Audience (TN-college chips + target 200);
    Incentive (₹30 base + up to ₹20 perf bonus). **Step 5 = "Review, fund & launch"**:
    the full per-completion **cost breakdown** as a line-item table — participant payout
    ₹50 + payment/compliance ₹8 + **Senu platform fee ₹42 = ₹100/completion** × 200
    target = **₹20,000 study budget** → "Held against your balance: ₹1,20,000 →
    ₹1,00,000". Ink (maroon-FREE) **"Fund & launch study"** CTA, unchanged. Numbers
    marked illustrative — pricing gated.
14. **Study monitor (D)** — the completions console scoped to "Split the Loot",
    re-scoped to the customer's **spend-to-date vs budget**: a KPI strip (128/200 ·
    spent ₹12,800 · budget ₹20,000 · remaining hold ₹7,200) + an ink budget bar (64%),
    unchanged. 3-pane (rail · table · fraud/quality drawer), Martian-Mono tnum, hairline,
    4px, near-monochrome. **Blinded arm model** (replaces the old Control/Treatment): an
    **ARM (blinded)** rail filter (Arm A / Arm B), an **arm-assignment balance** block
    (Arm A · 64 / Arm B · 64, 50/50 balance bar, "task-reported · Senu records, doesn't
    assign") + the note **"Arms blinded — Senu sees assignment balance, not meaning. Only
    Sidira de-blinds. Export rows are tagged by arm."**, an **arm** column printing only
    **Arm A / Arm B** (never Treatment/Control), and a drawer reading **arm: B ·
    blinded**. Payout status column (paid green dot / held·review warn / failed error —
    confirmed *participant* payout, the one green). Lime live accent. Its OWN data export:
    **"Download anonymized → your Sidira workspace"** + anonymized payload preview tagged
    **`"arm": "B"`** (PII stripped). The customer does NOT see Senu's platform fee here.

**Money-flow explainer (NEW small panel, between the two surfaces):** a compact
horizontal diagram — **Sidira (funds ₹100/completion) → Senu (keeps ₹42 fee) →
Participant (gets ₹50 via UPI)** — three boxes + arrows, near-monochrome, the ₹8
payment/compliance cost noted. Only the participant box uses payout-green ("Gets ₹50",
confirmed money); Sidira and Senu amounts are ink (business money). Caption: "Three
separate ledgers. Sidira pays, Senu earns the spread, participants get paid."

**Platform admin — Senu (desktop; what the Senu operator logs into — the money Senu
earns; the customer never sees this):**

15. **Revenue / platform-fee ledger (E · NEW)** — Senu's earnings. A KPI strip
    (charged to customers ₹3,40,000 · participant payouts ₹1,70,000 · pay/UPI+TDS
    ₹27,200 · **Senu net revenue ₹1,42,800** with lime live-dot) over a per-study table:
    charged-to-customer · payouts disbursed · payment/UPI+TDS costs · **Senu platform
    fee (net)** per study, with a running **"This month"** total (₹3,40,000 charged ·
    ₹1,70,000 payouts · ₹1,42,800 Senu net). All tnum, hairline, INK (business money,
    not participant-green), lime live-accent. The customer never sees this surface.
16. **Payouts & fraud (F)** — the completions/fraud console re-labeled as Senu's
    operational view **across all customers & participants** (study column instead of
    single-study), 3-pane, fraud chips (too-fast · failed-attn · dup-device), payout
    status (paid green dot / held / failed), a "Payout reconciliation CSV" export, and
    the per-participant fraud/quality drawer (study + customer = Sidira).
17. **Discount codes (G · NEW · v1.4)** — Senu's platform-admin discount-code manager
    (`admin.senulabs.ai/discounts`). A near-monochrome hairline table: **CODE · TYPE
    (Fixed / %) · VALUE · SCOPE · EXPIRY · USES**, two example rows (`SIDIRA20` · % · 20% ·
    Sidira · 2026-12-31 · 3/∞ ; `LAUNCH500` · Fixed · ₹500 · All · — · 12) + a **"+ New
    code"** ink button (lime "+"). tnum, 4px radius, lime live-accent, **no maroon**. A rail
    note states the discount comes out of Senu's platform fee and the participant payout is
    never discounted; the customer never sees this manager. Customers apply a code at the
    portal's **Review, fund & launch** step (frame C), where `SIDIRA20` shows applied
    (price ₹100 → ₹80 via the Senu fee ₹42 → ₹22; payout/pass-through unchanged).

## Motion

- Payout seal stamps on load (CSS `@keyframes`, 1.15→1, 280ms ease-out-quint), ₹
  figure counts up once in sync, one soft `navigator.vibrate(12)`. "↻ replay"
  re-stamps. No confetti, no coin-drop, no press-squish.
- `prefers-reduced-motion: reduce` → seal jumps to instant final state, counter
  snaps to ₹50, caret blink + all transitions disabled. Payout still confirmed.

## Self-review vs §9 refuse-list

| Refuse-list rule | Status | Notes |
|---|---|---|
| ❌ Confetti / coin-drop / press-squish / heavy haptics near money | ✅ honored | Seal is a notary stamp (scale-settle only). Single `vibrate(12)`, the only haptic. No confetti/coins anywhere. |
| ❌ Diyas / kolam / temple / rangoli / gold-gradient ornament | ✅ honored | Task illustrations are abstract metaphor only (linked circles, grid, cart). Culture = palette + Tamil type + receipt metaphor. |
| ❌ Payout-green for anything but confirmed money; marigold > 12% | ✅ honored | Audited every `#1B7A4B`/`--senu-payout` use: receipt seal, completion stamp (=paid), balance/passbook totals + rows, week-credited, study-monitor + payouts payout=paid status dots, and the **money-flow explainer's participant box ("Gets ₹50")** — all confirmed *participant* money. **Business money is rendered in INK, never participant-green:** Sidira's wallet balance (₹1,20,000), study spend/budget figures, the money-flow Sidira/Senu boxes, the budget bar, and **all of Senu's revenue-ledger figures incl. "Senu net revenue ₹1,42,800"** are ink + tnum — so green stays the sacred "₹ in a *participant's* account" signal. The one green validation tick on the UPI input is kept (brief-mandated affordance). Headless audit: across the 6 desktop frames, **9 payout-green status-dots (all participant "paid")**, zero green on any business-money figure. Marigold is participant-only, well under 12% per screen. **v1.4 discount math protects payouts:** applying `SIDIRA20` (20% off) reduces only the **Senu platform fee (₹42 → ₹22)** and therefore the per-completion price (₹100 → ₹80) and budget (₹20,000 → ₹16,000); the **participant payout (₹50) and payment/compliance (₹8) are never touched** — the sacred money stays whole, and all these business-money figures stay INK. |
| ❌ Lime in the logo/mark, on any participant surface; maroon in admin | ✅ honored (NO exception) | **v1.4: the lime tick is REMOVED from the wordmark dot** (founder call). The `.mark-dot::after` / `.aperture-dot::after` lime-tick pseudo-elements are deleted; the dot is now a **solid maroon disc** (maroon strike kept). Lime now appears **only** as the desktop live/active accent (LIVE dots, active rail items, selected rows, export/`+ New code` arrows, onboard token highlights, the review-step "discount applied" tag, active study-status dot, wallet "+" and revenue-net live-dots, instrument mark icons). Headless computed-style audit across all **10 phones + 7 desktops**: **0 lime hits on participant phone elements (incl. the now-maroon wordmark dot — all 3 dots show `::after content:none`, bg `rgb(122,31,43)`); 0 lime on the wordmark; 0 maroon hits on ANY desktop surface (customer portal OR platform admin, incl. the new Discount-codes frame G).** Both the customer "Fund & launch study" and "+ New study"/"+ New code" CTAs are dark-ink fill (`.ob-launch` / `.btn-export` / `.wallet-addfunds`). Maroon is now participant-brand only; every desktop surface is maroon-free. |
| ❌ Drop-shadows on receipt / OTP / earnings tape / admin / chrome | ✅ honored | Receipt, OTP cells, earnings tape, admin, balance bar, bottom nav all use 1px hairline + inset wells only. The single permitted soft drop-shadow (`--senu-shadow-card`) is on task cards only. The phone bezel / desktop window shadows are device-mockup chrome (the board's frame), not app UI. |
| ❌ Display type > 44px or > 700 weight; two similar sans paired | ✅ honored | Largest display is the splash wordmark at 42px; receipt ₹ at 40px. No weight > 700 (grep-verified). Pairing is humanist Anek vs squared Martian Mono — a true contrast axis, never two sans. |
| ❌ Forcing Tamil by default or bilingual stacking; fake-Paytm receipt | ✅ honored (v1.1 + v1.2) | **English is the default everywhere in the participant UI.** All previously Tamil-primary surfaces render English; Tamil is an **opt-in** (splash + Profile toggle, English `.on`) plus one illustrative inset. **v1.2:** the primary **wordmark is now English-first "Se•nu"** (DESIGN.md §1.1) on the splash and board header; Tamil **செ•நு** survives only as a small secondary/bilingual touch (splash secondary line, header inset), never the primary lockup. The only Tamil glyphs by default are that secondary wordmark touch and the **"ஒரு Sidira தயாரிப்பு · A Sidira product"** brand lockup — both exempt as brand, not UI copy. Receipt benchmarked to real UPI confirmations (masked VPA, UTR, seal-not-celebration). |
| ❌ Co-mingled customer / platform money (separate companies — DESIGN.md §7) | ✅ honored (v1.2) | The desktop work is split into **two surfaces with two logins and three ledgers**. The **Customer portal (Sidira)** shows only Sidira's balance, study budgets, spend, and invoices — its rail note and footnotes state the Senu platform fee is **never shown here**. The **Platform admin (Senu)** shows Senu's revenue/fee/payouts — **the customer never sees it**. **No single frame shows a Sidira study budget and Senu platform revenue together.** The money-flow explainer is the only place all three appear, and only as a labeled left→right pipeline (Sidira pays → Senu earns the spread → participant gets paid), not a co-mingled ledger. |
| ❌ Senu-side surface printing arm *meaning* (Treatment / Control) — blinding (DESIGN.md §7.3) | ✅ honored (v1.3) | **The Senu-side study monitor never prints "Treatment"/"Control."** The condition column/labels/filter were replaced with blinded **Arm A / Arm B**; the monitor shows **assignment balance** (Arm A · 64 / Arm B · 64), the drawer reads **arm: B · blinded**, and the anonymized export payload is tagged **`"arm": "B"`** — Senu records + tags the arm the task (Mode A) reports, never the meaning. The note "Arms blinded — Senu sees assignment balance, not meaning. Only Sidira de-blinds" makes the contract explicit. Headless audit: **0 leaf elements inside any `.desktop` frame print "Control" or "Treatment"**; the 8 monitor rows print only Arm A/Arm B. The phrase "control vs treatment" survives in exactly one place — the **onboard blinded chip** ("only you hold which arm is control vs treatment"), which is the *Sidira customer's* note that **they** hold the de-blind mapping (§7.3: Sidira holds the science), not a Senu read-out. |

### Honored grammar invariants (§1)

- **tnum** on every ₹ amount, count, OTP, timer, admin cell (`font-feature-settings:'tnum'`).
- **Hairline / inset depth** as the law; one task-card shadow only.
- **Single load-bearing accent per surface** (maroon on participant chrome, payout-green
  on confirmed participant money, lime on desktop live/active, ink on business money).
- **Refuse-list discipline** — audited above.

## Judgment calls / deviations

1. **Green UPI validation tick kept** even though the UPI field is a pre-money
   promise surface. The task brief explicitly specifies "a green tick," so it is
   honored as a validation affordance (icon-only, paired with the valid handle).
   The surrounding reassurance prose and frame were stripped of green to keep the
   sacred color from over-extending onto a promise. If a stricter reading is wanted,
   recolor `.input-tick` to maroon.
2. **Verified-tier badge → maroon, admin fraud-passes + "clean" chips → ink.** These
   are identity/quality states, not money, so green was pulled to protect the
   "green = ₹ in your account" contract. Admin green now lives only on the
   payout=paid status.
3. **Board-caption step numbers recolored off lime** to a neutral board tone, so lime
   never appears adjacent to a participant phone (even as board chrome).
4. **Static placeholder content.** Demographic/UTR/amount data is realistic but
   illustrative. Dark mode is defined in tokens but not rendered (DESIGN.md §10 Q6
   flags Phase-1 dark-mode scope as open).
5. **Flow-spine shared-element morphs (layoutId)** from §5 are represented statically
   (the brief card "grows" into the brief header via matched layout/illustration);
   the live morph is a build-time React concern, out of scope for a static mock.
6. **Maroon exception REMOVED (v1.2).** The v1.1 mock kept one sanctioned maroon fill
   (the operator "Launch study" CTA). DESIGN.md §9's "no maroon in admin" is now honored
   with **zero exceptions**: the customer "Fund & launch study" CTA is dark ink
   (`.ob-launch` → `--senu-ink`), as are "+ New study", every export button, and "Add
   funds". The headless audit reports 0 maroon hits across all 6 desktop frames. Maroon
   is participant-brand only.
7. **Tamil-mode opt-in shown as one illustrative inset (v1.1).** The default board
   renders English; a single inset pairs Default·English and Opt-in·தமிழ் task-list
   headers. The language toggles are visual-state only (static mock).
8. **English-first wordmark, Tamil as secondary touch (v1.2).** Per DESIGN.md §1.1, the
   primary lockup is Latin "Se•nu" (Anek 700, struck-disc "•" + lime tick). Tamil
   "செ•நு" is kept as a small secondary line on the splash and a muted inset next to the
   board-header wordmark — a bilingual brand touch, never the primary lockup. Polished
   SVG logos are being designed separately (`design/brand/`); this mock uses the Anek
   webfont text lockup and does not block on them.
9. **Two desktop surfaces from one console (v1.2).** The single "operator console" was a
   conflation of customer (Sidira) and platform (Senu). It is now two labeled surfaces
   with distinct login URLs (`app.sidira.ai/senu/*` for the customer portal,
   `admin.senu.app/*` for platform admin), a money-flow explainer between them, and two
   net-new screens (customer **Account & wallet**, Senu **Revenue ledger**). The
   pre-existing completions console was duplicated: the customer copy became the
   single-study **Study monitor** (spend-vs-budget, condition column, own-data export);
   the platform copy became **Payouts & fraud** (cross-customer study column, recon CSV).
   Illustrative cost numbers (₹50 + ₹8 + ₹42 = ₹100/completion) are labeled
   "illustrative — pricing gated" everywhere they appear, per the brief and DESIGN.md §7.2.

## Verification performed

Rendered headlessly (gstack browse, `file:///tmp/senu-mock.html`): **no console
errors, no failed network requests.** `document.fonts.check` reports both **Anek
Tamil (700) and Martian Mono (500) loaded**. DOM audit confirms **10 phone frames +
7 desktop frames** (v1.4 adds Discount codes · G) — Customer portal (Sidira): Account &
wallet · Studies · Onboard · Study monitor; the money-flow explainer; Platform admin
(Senu): Revenue ledger · Payouts & fraud · Discount codes — plus the language opt-in
inset, the splash language choice, and the payout seal carrying its `stamp` class on load.
Wordmark check: splash `.word` = "Senu", board header = "Senu · செ•நு" (English-first;
v1.4 wordmark dot is a solid maroon disc, no lime tick). Computed-style quarantine
audit across all 17 frames: **0 lime hits on participant phone elements (incl. the
now-maroon wordmark dot); 0 maroon hits on ANY desktop surface (the prior sanctioned
`.ob-launch` maroon CTA is now ink); 9 payout-green status-dots, all participant "paid".** Money-rule spot-check: Sidira
wallet balance (₹1,20,000), study spend/budget, and Senu net revenue (₹1,42,800) all
render in INK (`rgb(26,23,20)`) + tnum; the money-flow participant box ("Gets ₹50")
renders payout-green (`rgb(27,122,75)`). Visual spot-checks (splash, wallet, money-flow,
revenue ledger) confirm English-first wordmark, the customer↔platform split, no
co-mingled ledgers, near-monochrome instrument discipline, hairline depth, lime-only
desktop accent, masked VPA, and tnum rendering. Ledger separation verified: no frame
shows a Sidira study budget and Senu platform revenue in the same view.

**v1.3 re-verification (study-type / arms / blinding):** re-rendered headlessly — **no
console errors, no failed requests; Anek Tamil 700 + Martian Mono 500 both loaded; the
payout seal still carries `stamp` on load; 10 phone + 6 desktop frames intact (frame
count unchanged).** **Blinding-honesty audit:** the study-monitor `arm` column prints
`["Arm B","Arm A","Arm B","Arm A","Arm B","Arm A","Arm B","Arm A"]`; a DOM scan of
**every leaf element inside every `.desktop` frame found 0 occurrences of "Control" or
"Treatment"** as a visible Senu-side label (the only "control vs treatment" string is
the onboard blinded-chip note, a Sidira-held-mapping statement). **Maroon-desktop
audit:** 0 hits for `rgb(122,31,43)`/`rgb(94,22,32)` on color/background/border across
all `.desktop` elements (refuse-list §9 holds; the new Study-type / who-assigns
segmented controls and Type badges are ink/hairline, the Fund & launch CTA stays ink).
**New-element render check:** Study-type selector (Experiment on), who-assigns (Task
(Mode A) on), 2 blinded arms, 🔒 blinded chip, "split: task-controlled", arm-balance bar,
the blinding note, and 3 Experiment / 1 Data-collection type badges all present. Visual
spot-checks of the onboard, studies-list, and monitor frames confirm the additions match
the existing instrument style. Business money stays ink; payout-green untouched (still
participant-only).

**v1.4 re-verification (lime-free wordmark · discount codes · Mode-A declared arm):**
re-rendered headlessly (gstack browse) — **no console errors, no failed requests; Anek
Tamil 700 + Martian Mono 500 both loaded; the payout seal still carries `stamp` on load;
frame count now 10 phone + 7 desktop frames** (the new Discount-codes frame G is the +1).
**Lime-free-wordmark audit:** all 3 wordmark dots (`.mark-dot` ×2 + `.aperture-dot`)
compute to `background: rgb(122,31,43)` with `::after { content: none }` — the lime tick
is gone; `0 lime hits on the wordmark`. **Quarantine audit:** `0 lime hits on any `.phone`
participant element; 0 maroon hits on any `.desktop` element` (frame G included). **Discount
math check (read from the rendered DOM):** review step prints Senu platform fee `₹42 ₹22`,
Per completion `₹100 ₹80`, participant payout `₹50` and payment/compliance `₹8` UNCHANGED,
Discount `− ₹4,000`, Study budget `₹20,000 ₹16,000`, Held `₹1,20,000 → ₹1,04,000`, plus the
"participant payouts are never reduced" note — math correct, payouts protected. **Mode-A
arms check:** the Experiment-arms card now has **one** task URL + an Arm-reporting block with
field-name input `arm`, allowed-values input `A , B`, slot mapping `Arm A ← A` / `Arm B ← B`,
the `arm=B` helper example, the 🔒 blinded note, and **0** old duplicate `.ob-arm-url` rows.
**Discount-codes frame G:** the CODE · TYPE · VALUE · SCOPE · EXPIRY · USES table renders the
two example rows + the ink "+ New code" button (lime "+"), lime live-dot, near-monochrome,
no maroon. Visual spot-checks (splash + header wordmark, review step, arms block, frame G)
confirm all four surfaces match the existing instrument/participant style.
