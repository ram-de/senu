# Senu participant app — no-holds-barred redesign
### "முத்திரை / The Seal" — a two-council design direction (Claude × Codex)

**Worktree:** `design/app-no-holds-barred` · **Mocks:** `research/redesign/mocks/index.html` (open in a
browser — the payout screen is interactive: tap to replay).

This is a bold redesign proposal for the participant PWA, produced by two independent design councils
(Claude + Codex), grounded in the current `design/system/DESIGN.md` ("The Festival Ledger").

---

## ✅ LOCKED DECISION — theme (2026-06-22)

**Default theme = "Daylight" (light, warm porcelain).** Dark theme = "Oxblood Atmosphere," shipped as
a **Settings option** for indoors / night / OLED battery.

- Canonical mock: `research/redesign/mocks/index.html` (light, default).
- Dark option: `research/redesign/mocks/index-dark.html`.

Rationale: (1) sunlight legibility — students are outdoors on cheap screens; light wins in glare;
(2) trust — the money apps they already trust (GPay/PhonePe/banks) are light, and the white
"real-paper" receipt fights the scam prior; (3) brand continuity — the existing system is already
light-first, so light-default is the smaller change to ratify. Implementation notes for the eng port:
**persist the user's explicit choice**, optionally honor `prefers-color-scheme` for dark, but **light
stays the default when there's no signal**.

---

## The big idea

Two councils proposed two metaphors that turned out to be the same truth:

- **Claude → நாணயம் / Naanayam** — one Tamil word meaning *both* "coin/currency" *and*
  "integrity/honesty." The app is a **mint**: you don't fill a survey, you **strike a coin** stamped
  with your verified humanity.
- **Codex → கை முத்திரை / Kai Muthirai** — the living hand-seal. A *verified human passbook*: official
  enough to trust, alive enough to share, fast enough to believe.

Unified concept: **The Seal.** Your verified-human judgment is *struck* like a coin and *recorded* as
provable money. The brand already ships a struck-coin mark (Sidira's aperture re-cut as a coin), so
this is an **evolution of existing equity, not a departure.**

---

## The decisive design call: celebrate the SEAL, not the money

The single most important finding. **Three independent sources converged** — Codex's full council,
Claude's culture/trust seat, *and* the existing "Festival Ledger" refuse-list — on the same rule:

> **Do not over-celebrate the money. Proof-first celebration. No confetti, no coin-blast, no casino.
> The seal and the receipt are the hero; the rupee lands calm and verifiable. To a scam-wary Tamil
> Nadu student, restraint is the luxury signal.** Codex: *"evidence becoming celebration."*

A first iteration of these mocks used a gravity coin-shower on payout — exactly the move all three
sources warn against (it pattern-matches to scam earning apps). It was replaced. The "no-holds-barred"
brief is honored as **uncompromising craft**, and the uncompromising move here is restraint plus one
perfect effect. The bold spectacle now lives where it builds trust: the **seal draw**, the
**verified-human credential**, and a single **marigold foil shimmer** on the landed amount.

---

## Art direction

- **Material:** official paper + luminous digital ink. NOT glass, NOT crypto-gradient. Banking/trust
  surfaces are **light rice-paper**; brand/identity hero moments use **deep maroon velvet**; marigold
  is rationed to moments of *value*; green appears **only on landed money**.
- **Palette** (evolves existing maroon/marigold/green; adds verified-blue for digital trust):
  - Maroon `#5A1023` / deep ink `#16090D`
  - Marigold `#FFB000` (light, not paint) · gold-strike highlight `#FFF1C2`
  - Payout green `#16A34A` (landed only) · verified blue `#2F7DF6` (credential only)
  - Rice paper `#FFF7EA` · warm grey `#8E7A6A`
- **Typography:** **English by default; Tamil by choice** (ratified product rule — Tamil renders as
  the smaller secondary line, or as a chosen language mode, never forced/stacked-primary). Anek
  Tamil/Latin share one skeleton; **Martian Mono only** for rupees, UTRs, timers, IDs (mono = "system
  truth, not marketing"). Money in Western Arabic digits (students read ₹ in 0–9).
- **Motion:** brass-weight + restraint. Standard spring ~`stiffness 420, damping 34`; entrance ease
  `cubic-bezier(.16,1,.3,1)`; exits faster than entrances. One overshoot max, only on celebration.
  Perf: animate `transform`/`opacity` only; tiny capped canvas (≤~16 sparks) at payout; no WebGL in
  core flows; degrade to 30fps without breaking; honor `prefers-reduced-motion` + low-memory tier.

## The signature moment — "The Seal" (proof-first payout)

1. Screen dims to warm maroon; a **white receipt sheet rises** (the celebration happens *on the
   sheet*, not in random space).
2. A circular seal **draws in sequence** — three rings light in order: *Human verified → Task accepted
   → UPI sent* — then a green check strokes in. One tactile press (`1→.96→1`). Haptic `vibrate(12)`.
3. The amount sits in Martian Mono; status ticks **Processing → Sent to UPI → Landed**. A **single
   marigold foil shimmer** sweeps the number once. Restrained sparkle (≤16 specks), never a blast.
4. Transaction **proof** reveals: masked UPI (`priya@oksbi`), **UTR** `4421 8830`, timestamp, "your
   bank will confirm." Primary action: *View passbook.* Small copy/share icons — **never** an
   "invite friends" CTA on the payout high.
5. One weird delightful thing: on the receipt, a **foil glint** on device-tilt/drag — it makes the
   *screenshot* feel precious (and the screenshot is the cheapest growth channel).

The delight is the gold flash. The trust is the UTR. The dignity is that the student is paid for
**verified human judgment**, not chasing coins.

## Trust UX (the make-or-break)

Defeat the scam prior with **proof she can verify herself**, never claims we make:
- First 60s: proof blocks (instant UPI · no joining fee · every ₹ in passbook) + a **sample receipt**
  visible *before* signup + "Senu will never ask for your UPI PIN."
- Show the **UPI rail (UTR), not a closed wallet**. Never charge any fee. Never manufacture urgency.
  Never make referrals the path to money. Pending *review* shown separately from pending *payout*.
- Failed-payout recovery is explicit: "UPI failed. Money is safe. Retry or change UPI."

## Bilingual / culture

Tamil-first dignity, **Tanglish** spoken register (not bureaucratic translation), critical
warnings always bilingual, English kept for technical anchors (UPI, UTR) with Tamil explaining
nearby. Effort-bonus framed as **earned respect** ("Quality bonus +₹4"), never luck/scratch-card.
PWA-not-APK is itself a trust feature (no install friction, no "unknown sources" warning).

---

## The five mocked screens

1. **First 60 seconds** — maroon hero, the seal, three proof blocks, a real sample receipt, PIN
   warning. Converts the skeptic before asking for effort.
2. **Opportunity board** (home) — light paper, calm balance, verified-human chip, cards as *paid
   opportunities* with trust rows ("Pays instantly · Anonymized"), marigold edge on high-value.
3. **In-task** — focused, payout locked top-right (psychological anchor), big bilingual question, a
   non-accusatory "checked for completion quality" review line.
4. **The Seal** (payout) — the proof-first sequence above. The screenshot moment.
5. **Verified-Human Passbook** — the emotional center: a dignified credential (initials, human seal,
   blue scan-line once), the pride line *"Your verified human judgment has earned ₹3,480,"* and a
   ledger where **green = landed, marigold = in review**, every row carrying a checkable UTR.

---

## The name & logo

Product name stays **Senu** (unchanged). "The Seal / முத்திரை" is the design *concept*, not a rename.
The logo honors the existing brand spec and evolves it: the mark is a **struck coin** — Sidira's
six-blade camera-aperture re-cut as a minted coin (*the lab becomes currency*). The **"•" in "Se•nu"
is that coin in miniature** — the brand atom (a friendly dot to a student, an aperture to a
researcher). Assets: `mocks/logo.svg` (mark) + `mocks/logo.html` (wordmark, app-icon, mono, Tamil
"செ•நு", clearspace). English-primary lockup; Tamil lockup only in Tamil mode.

## Why maroon?

The existing system makes maroon the **structural brand color** (`#7A1F2B`) under a strict
three-color contract: **maroon = brand/structure · marigold = you're winning · green = money is real.**
The choice is deliberate on four axes, and the redesign keeps it:
1. **Trust / institution.** Deep oxblood reads as serious and bank-like — the opposite of the
   neon-gold-and-green palette of betting/"earn money" scam apps the student is primed to distrust.
   It also differentiates from fintech's default blue.
2. **Cultural warmth (palette, not clip-art).** Oxblood/maroon carries Tamil/South-Indian warmth
   (kumkumam, Chettinad, temple textiles) *through color and metaphor only* — the system explicitly
   bans diyas/kolam/temple ornament. It's warm without being a costume.
3. **Sibling-not-clone of Sidira.** Sidira is lime-on-dark (the lab); Senu is maroon-and-marigold
   (the festival ground outside it). Lime is CI-quarantined off every participant surface.
4. **It frees green to mean money.** Because maroon (not green) carries the brand, **green can be
   sacred to landed rupees only** — when the screen turns green, it literally means "₹ in your bank."
   That semantic is the whole trust play, and it only works if the brand color is something else.

Pressure-test: maroon is load-bearing precisely *because* it lets green stay rare. If we ever wanted
a bolder hue, the constraint to preserve is "brand color ≠ money color ≠ reward color."

## Where this intentionally breaks the current system (decisions to ratify)

- **Darker hero surfaces.** Current system is light "festival paper" throughout; this uses deep
  maroon for brand/identity moments while keeping **banking surfaces light** (the councils + the
  existing refuse-list all want calm light paper for money). Kept consistent for trust screens.
- **Subtle kolam lattice.** Current refuse-list bans kolam as clip-art. Used here only as a faint
  mathematical dot-grid (the tasteful reading) — *flag for review; easy to remove.*
- **Coin-shower was rejected** in favor of proof-first, aligning with the existing refuse-list.

## Source memos

Six council seats (3 Claude + 3 Codex) + a codebase-grounding pass informed this. Full seat memos are
available in the session transcript; this document is the synthesis and the buildable direction.
