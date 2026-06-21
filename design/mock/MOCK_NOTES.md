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

## Layout

A **flow board** on a neutral `#2a2724` page so the warm app surfaces pop. Header
band carries the செ•நு / Senu wordmark (struck-disc "•" + 2px lime tick), the
one-paragraph product context, and a color-rule legend. Participant screens render
as ~318px phone frames (rounded bezel, notch, status bar) in flow order, wrapping
into rows with caption + step number under each and an arrow connector between
consecutive screens. A **language opt-in inset** sits after the participant flow
(English-default vs Tamil-mode mini-cards). Below that the **operator console** —
the Phase-1 customer surface (the customer is Sidira) — renders as a labeled row of
three ~1280px desktop frames: **Studies list · Onboard experiment · Study monitor**.

## Screens

**Participant flow (in order):**

1. **Splash / brand** — செ•நு wordmark in maroon Anek 700, aperture-dot, **English
   tagline** ("5 minutes. Real money. / Paid to your UPI the moment you finish."), a
   small **"English / தமிழ்" language choice (English selected by default)**, and the
   "ஒரு Sidira தயாரிப்பு · A Sidira product" footer lockup (brand line, bilingual in
   both modes).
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

**Operator console — experiment onboarding (desktop, the Phase-1 customer surface;
the customer is Sidira):**

11. **Studies list (A)** — table of every study Senu runs for Sidira (Split the Loot =
    Active · Anchor & Adjust = Draft · Mock Checkout A/B + Reaction Baseline =
    Completed), with status, completions/target, payout spent, updated. Lime status
    dot on the active row. **"+ New study"** button (dark-ink fill, not maroon).
12. **Onboard experiment (B)** — the create flow for "Split the Loot": Basics (title ·
    research intent "cooperation & fairness under uncertainty" · Game task-type
    segment); **Task source = Bring Your Own Task** (pasted task URL
    `decisionlab.click/game/split-the-loot`, auto-wired participant URL
    `?participant_id=SENU_TOKEN` + completion redirect `senu.sidira.ai/complete?token=…`
    with lime token highlights, "Test link" button); Audience (TN-college chips +
    target 200); Incentive (₹30 base + up to ₹20 perf bonus, quality-signal note);
    Review & launch (cost estimate 200 × per-completion → ≈ ₹8,200, **maroon "Launch
    study" CTA** — the one sanctioned maroon fill, founder-requested). 5-step rail with
    lime active marker.
13. **Study monitor (C)** — the completions console re-scoped to "Split the Loot":
    3-pane (rail · table · fraud/quality drawer), Martian-Mono tnum, hairline rows, no
    zebra, 4px radius, near-monochrome. **Condition** column (Control/Treatment) instead
    of cross-task. Fraud chips (too-fast · failed-attn · dup-device) in warn/error.
    Payout status column (paid green / held·review warn / failed error). Lime live
    accent (LIVE dot · active rail item · selected row · export arrow). Prominent
    **"Download anonymized JSON/CSV → Sidira"** primary button + anonymized payload
    preview (`study: split_the_loot`, `condition: treatment`, PII stripped). The
    Phase-1 deliverable.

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
| ❌ Payout-green for anything but confirmed money; marigold > 12% | ✅ honored | Audited every `#1B7A4B`/`--senu-payout` use: receipt seal, completion stamp (=paid), balance/passbook totals + rows, week-credited, monitor payout=paid status. **Deliberately removed green** from the UPI reassurance prose, the Verified-tier badge (→maroon), fraud-pass marks (→ink), and "clean" chips (→ink) so green stays sacred. The one green validation tick on the UPI input is kept because the brief explicitly asks for it (validation affordance, icon-only). The new operator screens add **no marigold and no payout-green except the paid status** (study payout-spent figures are ink, not green — they are operator spend, not participant money). Marigold is a few small participant surfaces (streak ring, one task illustration, playing edge, ₹ pill tint) — well under 12% per screen. |
| ❌ Lime on any participant surface; maroon in admin | ✅ honored (one sanctioned exception) | Lime appears only as the participant mark-tick (`.mark-dot::after`, `.aperture-dot::after`) and as the operator live accent (LIVE dot, active rail/step, selected row, export arrow, onboard token highlights, active study-status dot, operator mark icon). Headless computed-style audit: **0 lime hits on participant phone elements; maroon appears in the operator surfaces exactly once — the `.ob-launch` "Launch study" CTA background.** That single maroon fill is the founder's explicit CHANGE-2 request ("a maroon 'Launch study' CTA"); it overrides §9's blanket "maroon in admin" ban for this one primary action. The "+ New study" button uses dark-ink fill (not maroon) to keep the exception minimal. Every other operator surface is maroon-free. |
| ❌ Drop-shadows on receipt / OTP / earnings tape / admin / chrome | ✅ honored | Receipt, OTP cells, earnings tape, admin, balance bar, bottom nav all use 1px hairline + inset wells only. The single permitted soft drop-shadow (`--senu-shadow-card`) is on task cards only. The phone bezel / desktop window shadows are device-mockup chrome (the board's frame), not app UI. |
| ❌ Display type > 44px or > 700 weight; two similar sans paired | ✅ honored | Largest display is the splash wordmark at 42px; receipt ₹ at 40px. No weight > 700 (grep-verified). Pairing is humanist Anek vs squared Martian Mono — a true contrast axis, never two sans. |
| ❌ Forcing Tamil by default or bilingual stacking; fake-Paytm receipt | ✅ honored (v1.1) | **English is the default everywhere in the participant UI.** All previously Tamil-primary surfaces (task titles, time chips, UPI reassurance, Start/Finish CTAs, receipt "Paid to your UPI", passbook total, verified tier) now render English. Tamil is an **opt-in**: an "English / தமிழ்" choice on the splash (English `.on`) and a Profile toggle (English `.on`), plus one illustrative Tamil-mode inset. The only Tamil glyphs that remain by default are the **செ•நு wordmark** and the **"ஒரு Sidira தயாரிப்பு · A Sidira product"** brand lockup — both explicitly exempt as brand, not UI copy. Receipt benchmarked to real UPI confirmations (masked VPA, UTR format, seal-not-celebration). |

### Honored grammar invariants (§1)

- **tnum** on every ₹ amount, count, OTP, timer, admin cell (`font-feature-settings:'tnum'`).
- **Hairline / inset depth** as the law; one task-card shadow only.
- **Single load-bearing accent per surface** (maroon on chrome, green on money, lime in admin).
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
6. **Maroon "Launch study" CTA in the operator console (v1.1).** §9 bans maroon in
   admin, but the founder's CHANGE-2 brief explicitly requests "a maroon 'Launch
   study' CTA." Honored as the single sanctioned maroon fill in the operator surfaces;
   the "+ New study" primary button uses dark-ink fill instead to keep the exception
   to one element. If a stricter §9 reading is wanted later, recolor `.ob-launch` to
   `#1A1714` (dark ink) to match `.btn-export`.
7. **Tamil-mode opt-in shown as one illustrative inset (v1.1).** Per the brief's "you
   may show ONE screen variant," the default board renders English; a single inset
   pairs the Default·English and Opt-in·தமிழ் task-list headers to demonstrate what
   Tamil mode looks like without forcing it anywhere in the live flow. The language
   toggles are visual-state only (static mock); the live switch is a build-time
   content concern.
8. **Study monitor re-scoped to one study.** The pre-existing completions console is
   relabeled as the live monitor for "Split the Loot": the cross-task filter/column
   became a **Control/Treatment condition** filter/column (a single game has
   conditions, not multiple tasks), and the payload preview now carries
   `study`/`condition` keys. The export button is unchanged — still the prominent
   Phase-1 deliverable.

## Verification performed

Rendered headlessly (gstack browse, `file:///tmp/senu-mock.html`): **no console
errors, no failed network requests.** `document.fonts.check` reports both **Anek
Tamil (700) and Martian Mono (500) loaded**. DOM audit confirms **10 phone frames +
3 operator desktop frames** (studies list · onboard · study monitor), the language
opt-in inset, the splash language choice, and the payout seal carrying its `stamp`
class on load. Computed-style quarantine audit: **0 lime hits on participant phone
elements; maroon in the operator surfaces appears exactly once (the sanctioned
`.ob-launch` CTA).** Studies-list "payout spent" figures verified ink, not
payout-green. Visual spot-checks (splash, onboard frame, language inset) confirm
English-default copy, near-monochrome operator discipline, hairline depth, lime-only
operator accent, masked VPA, and tnum rendering.
