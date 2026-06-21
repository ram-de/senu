# Senu — Design System: The Festival Ledger

> Canonical source of truth for every visual, UI, and brand decision in Senu.
> v1, 2026-06-21. Produced by a 5-direction design council (impeccable ·
> ui-ux-pro-max · design-taste-frontend · design-motion-principles · Tamil/India
> brand-trust lens), 3 judges, synthesis. Provenance: `COUNCIL.md`. Tokens:
> `tokens.css`. Read this before touching any Senu UI.

## 0. The one job

Convince an 18-year-old on a ₹6,000 Android over campus wifi that **this is real
money, not a survey-for-cash scam** — while keeping the daily-return loop
motivating. Senu can't win on pay (₹50/5-min ≈ $7.20/hr is *below* Prolific's $8
floor — see `research/NEED_RESEARCH.md`); it wins on **legitimacy and instant,
visibly-honest payout.** Every decision below serves that.

## 1. Identity & relationship to Sidira

**DECISIVE: distinct Senu identity — a sibling to Sidira, not a clone.** Senu does
NOT inherit Sidira's "Reading Console" (paper-bench + dark-glass + phosphor-lime +
narrow-uppercase wordmark). On a Gen-Z Tamil student deciding whether to trust an
app with their UPI ID, that instrument language reads cold, foreign, and
official-government-form — the precise conversion killer.

What Senu **inherits is grammar, not skin** — four invariants:
1. **Tabular numerals (`tnum`)** on every rupee amount, count, OTP, timer, admin cell.
2. **Hairline / inset depth** — drop-shadows banned on chrome and money surfaces;
   depth comes from 1px hairlines and inset wells. (One soft warm shadow permitted
   on playful task cards only.)
3. **A single load-bearing accent budget** per surface.
4. **The refuse-list discipline** (§9).

The **family handshake is literal in exactly one place**: Sidira's signal-lime
(`#C8FF3D`) appears ONLY as the live/active accent in the **operator/admin** console
(the one surface a Sidira operator touches). **Lime is NOT in the logo or mark** (v1.2
— founder call) and never on a participant surface. The footer carries a quiet
bilingual lockup **"ஒரு Sidira தயாரிப்பு · A Sidira product"**.

> In one line: **Sidira is the lab; Senu is the festival ground outside it.**

### 1.1 Wordmark & mark
- **Wordmark (v1.2 — English-primary, no lime):** the primary, readable wordmark is
  the Latin **"Se•nu"** in Anek (display 700) — English-first, set everywhere as the
  default lockup. The **"•" is the brand atom**: a small **solid maroon struck-disc**
  (no lime tick — founder call) — a friendly dot to a student, a quotation of Sidira's
  aperture to a researcher. The "•" sits where the Tamil "செ•நு" carries it, so the two
  scripts share one silhouette.
- **Tamil glyphs are secondary** — "செ•நு" appears only inside Tamil language-mode and
  on bilingual brand surfaces; it is never the primary lockup. (Mirrors §3: English
  default, Tamil opt-in.) Final wordmark/mark SVGs live in `design/brand/`.
- **Mark (icon/favicon):** the Sidira six-blade aperture re-cut as a struck-coin rim
  in maroon `#7A1F2B`; the aperture center IS the coin face. **All maroon — no lime.**
- Ship **one SVG mark + one SVG lockup** and reuse. Do not recreate as raster.
- Founder-mode dual-color mark variant: brand-mode surfaces only (favicon, app icon,
  public landing) + the in-product completion aperture-close beat — never resting in
  the participant nav or dashboard (mirrors Sidira DESIGN.md §1.3).

## 2. Color

Light-first with an honest dark mode (low-end OLED battery + TN outdoor glare). Body
is a true near-white, **not cream** — deliberately rejecting parchment and the 2026
AI-sand default. Full values in `tokens.css`.

| Role | Token | Hex | Rule |
|---|---|---|---|
| Background | `--senu-bg` | `#FBF9F4` | clean fresh paper, faint warm tilt |
| Surface | `--senu-surface` | `#FFFFFF` | cards, money UI |
| Sunk | `--senu-surface-sunk` | `#F1EEE6` | inputs / wells |
| Ink | `--senu-ink` | `#1A1714` | warm near-black |
| Ink muted | `--senu-ink-muted` | `#6B6358` | passes body contrast |
| **Primary (maroon)** | `--senu-primary` | `#7A1F2B` | brand chrome, mark, primary buttons, headers |
| **Accent (marigold)** | `--senu-accent` | `#F2A516` | streaks/XP/in-progress sweep, **≤12% of any screen** |
| **Payout (verified green)** | `--senu-payout` | `#1B7A4B` | **SACRED — confirmed money ONLY**; green on screen literally means "₹ in your account" |
| Payout seal | `--senu-payout-seal` | `#0E5235` | seal/stroke pair |
| Error | `--senu-error` | `#C8362A` | |
| Warn | `--senu-warn` | `#C77A12` | **held distinct from marigold** so a warning never reads as a reward |
| Lime (Sidira handshake) | `--senu-lime` | `#C8FF3D` | **QUARANTINED** to the operator/admin live accent ONLY; **not in the logo/mark**, never fills, never on any participant surface |

**Three colors carry the whole emotional contract: maroon = brand/structure,
marigold = you're winning, green = money is real.** Payout green always pairs with
the seal/check icon (never color alone). Contrast verified: maroon on bg 8.9:1;
ink-muted body 6.8:1; payout green text/icon ≥5:1.

Dark mode: `--senu-bg-dark #14110E`, surfaces `#1F1B17`; maroon lifts to `#C84A5A`;
marigold + green hold; lime quarantine unchanged.

## 3. Typography

- **Display/UI:** **Anek** (Anek Tamil + Anek Latin, Ek Type) — one superfamily
  carries both scripts at identical weight/rhythm, killing the bilingual mismatch
  that is the #1 tell of a lazy India app. Weights: 700 task titles / rupee figure,
  600 buttons/labels, 500 body, 400 long bilingual prose (consent, brief) at 16px+.
  Long-Tamil-prose fallback: **Mukta Malar**.
- **Money / OTP / IDs / timers / admin tables:** **Martian Mono** (tight weight,
  `tnum` on) — squared geometry makes a UPI ref or 6-digit OTP read as
  machine-verified. The "real infrastructure" cue at the riskiest trust moments.
- Contrast axis pairing (humanist variable sans vs squared mono); never two similar sans.
- **Hard rule:** no display face above **700 weight or 44px** — energy comes from
  color and motion, not shouting type.
- **Language rule (v1.1):** **English is the default.** Tamil is an **opt-in**
  language mode, offered as a small "English / தமிழ்" choice at onboarding and in
  Profile. The UI renders in English unless the user chooses Tamil; **never force
  Tamil or bilingual stacking by default.** When Tamil mode is on, key labels (CTAs,
  money, consent) render in Tamil. The செ•நு wordmark keeps its Tamil glyphs in both
  modes (it is the brand, not UI copy). Anek covers both scripts, so the language
  switch is a content choice, not a font change.
- Scale (rem): .75 / .875 / 1 / 1.125 / 1.25 / 1.5 / 1.875 / 2.25 (display cap).

## 4. Spacing, radius, elevation

- **Space:** 4px base; participant rhythm 16/24; inline money rows use a tight 12px
  step. Scale: 4 / 8 / 12 / 16 / 24 / 32 / 48 / 64.
- **Radius:** participant cards & buttons 12px; chips/payout-badges full-pill;
  primary CTA pill ≥56px tall. **The Payout Receipt breaks the scale — 4px sharp
  corners + perforated top edge** (a ledger document; the contrast is the trust
  signal). Admin radius 4px everywhere, no pills.
- **Elevation:** hairline-and-inset is the law. Chrome + all money surfaces: 1px
  hairline + inset wells; drop-shadows **banned** on receipt, OTP, earnings tape,
  admin. One permitted soft shadow, task cards only: `0 2px 8px rgba(26,23,20,.06)`.
- **Touch:** 44px min target, 56px primary; money + primary action always in the
  lower 60% of viewport (one-hand reach).
- **Low-network law:** skeletons are first-class; every screen renders meaningful
  text+layout at 2G **before** color assets load.

## 5. Motion — "settle, then confirm"

Warm where motivation lives; suddenly quiet and document-like at the two trust
moments (OTP, payout). **Frequency-gated** (the low-end-Android perf contract):
frequent interactions (scroll, tab, hover, list-enter) are instant ≤120ms; springs
are reserved **surgically** for rare money moments. Spring physics, never linear,
**never bounce/elastic on money** (bounce reads casino).

Signature moments:
1. **The Payout Seal** (defining beat) — on confirmed UPI payout a circular
   verified-green seal STAMPS onto the receipt (scale 1.15→1, 280ms ease-out-quint),
   one soft haptic `vibrate(12)`, press-shadow settles, ₹ figure counts up once in
   Martian-Mono `tnum`, bottom money-bar increments in sync. Notary stamp on paper —
   **no confetti, no coin-drop** (both read cheap/casino near real money).
2. **Flow spine** — shared-element `layoutId` on the green CTA: "தொடங்கு / Start"
   morphs into "Submit · Get paid"; task card grows into brief header. Continuity =
   trust; nothing teleports.
3. **Task completion** — card edge fills marigold left→right, folds into earnings tape (pulses once).
4. **Streak ignite** — streak number gets a brief marigold glow-ring on daily return.
5. **App-open** — the செ• aperture-dot does one quiet aperture-close (280ms, once, never loops).

`prefers-reduced-motion`: seal crossfades, counters snap, glows static, layoutId
becomes instant swap — payout still confirmed visually + haptically. Admin motion =
underline-wipes + row-expand only.

## 6. Signature components

1. **Payout Receipt** (hero / trust anchor) — 4px sharp corners, perforated top,
   white on bg. Verified-green seal · ₹ in Anek 700 · "Paid to name@upi" (masked
   VPA) · UTR ref in Martian-Mono `tnum` · timestamp · hairline "ஒரு Sidira
   தயாரிப்பு · A Sidira product" + Razorpay/UPI lockup. Reads as a bank receipt,
   engineered to be screenshot-and-shared. **Benchmark against real UPI receipts.**
2. **OTP / Verify field** — six discrete Martian-Mono coin-slot cells, maroon focus
   ring, auto-advance, verified-tick, resend timer. The strongest "real
   infrastructure" signal at the riskiest moment (phone signup).
3. **Task Card** — rounded 12px, one soft shadow, task-type illustration slot (NO
   diyas/kolam/temple clip-art — culture lives in palette+type+metaphor), marigold
   payout pill (₹50), time chip, corner completion stamp. Cards **vary by type** so
   the feed never reads as identical-grid slop. Bilingual title.
4. **Earnings Meter** — a horizontal ledger-**tape** (the thunduppadi made digital),
   not a ring chart: paid entries stack as green-sealed rows with a running `tnum`
   total. Persistent slim version pinned to bottom nav (balance = emotional anchor);
   tap expands into the **passbook** (reconciled, exportable; reads as a bank
   passbook, not a game scoreboard).
5. **Admin Completions Table** — 3-pane (rail filters · table · fraud drawer),
   Martian-Mono `tnum`, hairline rows, no zebra, 4px radius. Fraud/quality flags
   (too-fast · failed-attention · duplicate-device) as icon-first maroon/warn chips.
   Lime = live/active accent. **"Download anonymized JSON/CSV → Sidira" is a
   first-class primary button** — the actual Phase-1 deliverable, never buried.

## 7. The three surfaces

**Sidira and Senu are separate companies.** Sidira is an arm's-length paying
customer, not "us." The product NEVER co-mingles their accounts, data, or money.
Three distinct surfaces, three distinct logins.

**App shape:** only **participants need a mobile app** (mobile-first installable PWA).
The **Sidira customer portal** and the **Senu platform admin** are **desktop web apps**
— cleanest as one role-gated web app (customer area vs operator area), not two
codebases. So: 1 participant mobile PWA + 1 role-scoped web app.

**Domains (Senu owns `senulabs.ai`):** all Senu-operated surfaces live on Senu's own
domain — participant app `app.senulabs.ai`, Senu platform admin `admin.senulabs.ai`,
Sidira's customer portal `customer.senulabs.ai` (Senu operates it → Senu's domain),
task completion redirect `senulabs.ai/complete`. Only the **data-export destination**
points back to Sidira ("→ your Sidira workspace"). Nothing Senu-operated lives on
`sidira.ai` — that co-mingling is exactly what the separate-company model forbids.

- **Participant** (mobile PWA) — no install, single-column, thumb-first. Warm
  maroon-and-marigold, Gen-Z, zero temple/rangoli clip-art. **English default, Tamil
  opt-in** (§3). LOUD for motivation; QUIET and document-like at OTP + payout. Bottom
  nav: Tasks / Earnings / Profile (56px). Fast on cheap Android over 3G; honest dark.
- **Customer portal — Sidira** (desktop) — where the **customer** funds its account,
  onboards experiments (BYO task), monitors **its own** studies, and downloads **its
  own** data. Sees its **balance, study budgets, spend, invoices** — never Senu's
  revenue or other surfaces. Near-monochrome, hairline, `tnum`, 4px radius; lime live
  accent. This is the surface Sidira logs into.
- **Platform admin — Senu** (desktop) — the **operator's** internal console: payouts,
  fraud/quality, participant management, **discount codes** (create/manage — fixed or
  %, §7.2), and the **Senu revenue / platform-fee ledger** across all customers. Sees
  money Senu *earns*; the customer never sees this. Same instrument language; the one
  surface that wears Sidira's *visual* DNA.

> Phase 1: one founder may operate both desktop surfaces, but the **system models
> them as distinct accounts with distinct ledgers.** Never build a screen that shows a
> customer's study budget and Senu's platform revenue in the same view.

## 7.1 Customer onboarding — study-creation flow (Sidira customer portal)

Phase-1 customer onboarding = a lean study-creation flow (BYO task) inside the
**Sidira customer portal**, not a self-serve public marketplace. **Not every study is
an A/B test** (see §7.3). Onboarding **Split the Loot**:
1. **New Study** — title, research intent.
2. **Study type** — **Data collection** (single condition, observational) OR
   **Experiment** (A/B / multi-arm, randomized). Drives steps 3 & 6–7.
3. **Task source = Bring Your Own Task** —
   - *Data collection:* paste one task URL.
   - *Experiment:* choose **who assigns the arm** — **the task** (Mode A: it self-
     randomizes & reports the arm back, e.g. Split the Loot) or **Senu** (Mode B: we
     randomize & route).
     - *Mode A (one URL):* declare the **arm-reporting contract** — the **field name**
       the task returns (default `arm`) and its **allowed values** (e.g. `A`, `B`),
       each mapped to an arm slot/label. Senu validates the returned value against this
       set and tags the row. (This is how Senu tells A from B when the URL is shared.)
     - *Mode B:* define arms — each arm = a task URL OR one URL + an arm param
       (`?arm=…`) **Senu appends**, a **name**, and a **split %** (default 50/50).
     Arm names may be neutral ("Arm A / Arm B") to stay blinded, or "control/treatment".
   Senu wires `?participant_id=SENU_TOKEN` (+ `&arm=…` in Mode B) + completion redirect
   `senulabs.ai/complete?token=…`; a "test link" verifies the round-trip **and that the
   declared arm field comes back** (Mode A).
4. **Audience** — TN colleges (city, type, year, language, min reputation) + target
   sample size (per arm for experiments).
5. **Incentive** — ₹30 base + up to ₹20 bonus (performance-based) or flat; quality
   signals that release the bonus.
6. **Review, fund & launch** — full cost breakdown (per-completion price ×
   sample) shown line-itemed (§7.2); **apply a discount code** here if you have one
   (fixed or %, reduces the charged cost); the (discounted) budget is **held against
   Sidira's prepaid balance**; launch is blocked if the balance is short ("Add funds").
   → live to pool.
7. **Monitor** — completions scoped to the study + **spend-to-date vs budget**
   (customer's own spend, not Senu's fee). For experiments, **arm assignment counts /
   balance** (the labels Sidira gave; Senu stays blind to meaning if blinded).
8. **Export → Sidira** — anonymized dataset, **tagged with `arm`** for experiments;
   Sidira de-blinds and analyzes.

## 7.3 Study types, experiment arms & blinding

- **Data collection** (default, most early studies): one condition, everyone plays the
  same task; Senu collects behavior. No treatment/control — those concepts don't exist
  here. Don't render an arm column for these.
- **Experiment**: 2+ arms. The experiment logic lives **inside the task**
  (decisionlab.click). **Where the randomization happens is a per-study choice** — Senu
  supports both modes (set at onboarding: "who assigns the arm?"):
  - **Mode A — task assigns** (default for self-contained tasks like **Split the
    Loot**): the task itself flips the coin, runs the arm, and **reports the arm back**
    in the completion payload — as a **declared field** (e.g. `&arm=B` on the redirect
    or `{"arm":"B"}` in the postback). Senu sends all participants to the one URL and
    **records + tags** with the reported value. **Senu does NOT randomize here.**
    - **Arm-reporting contract (declared at design time, §7.1):** the same shared URL
      can't tell A from B — the **returned value does.** So Sidira declares the field
      name + its allowed values up front; Senu validates each completion's value
      against that set and rejects/queues anything outside it. Without the declaration
      Senu can't interpret the task's output — it's required, not optional.
  - **Mode B — Senu assigns**: when arms are separate URLs / a `?arm=` param and the
    task does *not* self-randomize. Sidira declares the arms + split %; **Senu flips the
    coin per participant, routes** to the right variant, records the assignment. Choose
    this to guarantee balanced/stratified assignment across the panel.
- Senu's **guaranteed** job either way = **identity + traffic + payment + data capture &
  arm-tagging.** Randomization is Senu's job **only in Mode B**.
- **Who knows what:**
  - **Sidira knows the *meaning*** (which arm is the change) — it built & named the
    task. In Mode A it owns the randomization too. For Split the Loot, only Sidira knows
    Control = standard, Treatment = its mod.
  - **Senu never needs the *meaning*.** In Mode A it doesn't even assign — it records
    the arm the task reports. In Mode B it assigns by neutral label and still doesn't
    know which arm is treatment.
- **Blinding:** Senu stays blind to which arm is "treatment" in both modes — in Mode A
  automatically (it only sees the labels the task reports), in Mode B via neutral "Arm
  A / Arm B" naming with Sidira holding the de-blind mapping. Senu is a **faithful
  plumbing + payment + data layer; Sidira holds the science** (and, in Mode A, the
  randomization).

Deferred (NOT here): AI Task Builder, template library, self-serve researcher signup,
reputation marketplace. Those return only when an external buyer is validated.

## 7.2 Money flow & billing — Sidira pays, Senu earns, participants get paid

One direction: **Sidira (customer) → Senu (platform) → participants.** Three ledgers,
never co-mingled.

- **Funding (how Sidira allots money):** Sidira holds a **prepaid billing account**
  (wallet) on Senu. It tops up and/or commits a **per-study budget** that is **held**
  when the study launches. Phase 1 = prepaid only (no invoicing/credit risk).
- **Charging (per verified completion):** per-completion **price charged to Sidira** =
  `participant payout + payment/compliance pass-through + Senu platform fee`. On each
  server-verified completion (§8.1): debit Sidira's balance by the price, pay the
  participant their payout via UPI (#6), accrue the platform fee to **Senu revenue**.
  Under-delivery refunds the unspent hold to Sidira.
- **Platform fee (how Senu earns):** the **spread** per completion, accrued
  automatically into Senu's revenue ledger. Senu is merchant-of-record. Mechanics:
  participant cash-out is a **RazorpayX Payout** to the participant's UPI/fund account
  (NOT Razorpay Route — Route splits *incoming* payments and is the wrong model here,
  see ARCHITECTURE.md codex#9). The fee is simply the modeled spread retained in Senu's
  books; it is not a payment-gateway split. (Phase 2 — billing/revenue ledger.)
- **Illustrative line-item** (numbers gated on #13 pricing pilot / #15 buyer talks):
  payout ₹50 + payment/compliance ₹8 + **Senu fee ₹42 = ₹100/completion**; a
  200-sample study = ₹20,000 budget, **Senu keeps ₹8,400**. Always shown as a
  transparent breakdown, never a single opaque number.
- **Discount codes:** the **Senu operator creates** discount codes in the platform
  admin — each a **fixed amount OR a percentage**, with optional scope (per-customer),
  expiry, and usage cap. The **customer applies a code while designing the study**
  (at Review, fund & launch); the discount reduces the **study cost charged to the
  customer**, lowering the held budget. It comes out of **Senu's platform fee** (the
  participant payout and pass-through costs are never discounted — payouts stay whole).
  The applied code + amount shows on the customer's invoice and nets against Senu
  revenue. (Billing currency: customer billing may be USD while payouts are ₹ — FX is
  an open item, §10; discounts apply in the billing currency.)
- **Three views, strictly separated:** Sidira sees *its* balance/budgets/spend +
  invoices (customer portal). Senu sees *revenue/fees/payouts/margin* (platform admin).
  Participant sees *earnings/passbook*. No screen mixes a customer budget with Senu
  revenue. Receipts/exports name both companies ("ஒரு Sidira தயாரிப்பு") but keep books
  apart.

## 7.4 The data model — what Senu captures vs what the task holds

The customer (Sidira) **owns the task** (Split the Loot on decisionlab.click), so it
already captures the gameplay. **Senu's product is NOT recording the game** — it is the
**verified-human panel + trust layer** the customer can't easily build itself. (Matches
the research: the scarce thing is *access to trustworthy non-WEIRD subjects*, not
behavioral-measurement tooling.)

- **Senu's layer (always):** anonymized demographics (college/type/year/city/language),
  verified-unique-human flag, quality/fraud signals (time-on-task, attention pass,
  device + phone uniqueness, response-time z-score), the **arm tag** (experiments),
  payment + consent status — all keyed by a **token**.
- **The task's layer (Sidira):** the behavioral gameplay (choices, outcomes), generated
  inside the task.
- **Join model (default for a task-owner like Sidira):** Senu exports its panel layer +
  token; Sidira **joins** to its own behavioral data. Senu = subjects + trust; Sidira
  keeps the gameplay.
- **Capture model (optional):** the task POSTs its behavioral payload to Senu on
  completion (keyed by token); Senu merges + exports **one** anonymized file. For
  customers who don't own their data pipeline, or want Senu as the single source. Sidira
  may opt in but needn't.
- **Data collection vs experiment = same export shape**; the experiment just adds the
  `arm` column (+ Senu balancing/reporting). See §7.3.
- **Where the quality signals come from** even though the game is the customer's: Senu's
  in-app overlay (§8.1) times the session, Senu owns identity (phone/device uniqueness),
  and the task reports attention checks in its completion payload.
- **Compliance:** Senu holds consent + anonymization for the panel layer; any
  capture-mode behavioral data flowing through Senu is anonymized + DPDP-bound too (#12).

## 8. Flow (participant)

splash (with a small English / தமிழ் language choice) → phone-OTP → college details
→ UPI id (live-validated, "Your money comes here") → browse task cards → task brief
(card grows into header) → play (in-app browser overlay, server-verified completion — §8.1) → completion
(marigold sweep) → instant UPI payout (green seal stamps) → earnings/passbook. DPDP
consent + 18+ gate at signup, rendered with receipt-grade sobriety. All copy English
by default; Tamil only when the user opts in.

## 8.1 Task runner — how a task plays (the "play" step)

A task (e.g. Split the Loot) runs on its **own web origin** (decisionlab.click), not
in Senu's app code — but the user must **never feel handed off** to a random site.

- **In-app browser overlay** — the game opens full-screen *inside* Senu, wrapped by a
  thin Senu header ("Split the Loot · a Senu task" + ✕). PWA = managed overlay; native
  wrapper = Android Custom Tab / iOS `SFSafariViewController`. No raw-browser cliff.
- **Arm routing (experiments, §7.3):** in **Mode B** Senu randomizes the participant
  and appends the arm — `…?participant_id=TOKEN&arm=A` (or routes to that arm's URL),
  recording the assignment. In **Mode A** (e.g. Split the Loot) the task self-assigns
  and **reports its arm back** via the **declared arm field** (§7.3) in the completion
  payload; Senu validates the value against the declared set and tags the row. Either
  way the arm rides into the export. Data-collection studies have no arm.
- **Completion is server-verified, never page-trusted** — a one-time signed token
  bound to (user · study · attempt) launches as `…?participant_id=TOKEN`; completion
  arrives via redirect/postback to `senulabs.ai/complete?token=…&code=…` (or
  server-to-server webhook) and is only honored after Senu's server validates token
  validity + unused + min-time-on-task + one-per-task + device/phone uniqueness (#11)
  AND the behavioral payload exists. A spoofed redirect alone never pays. (See #4/#7/#11.)
- **Two tiers** — **first-party** tasks we control (decisionlab.click): iframe +
  `postMessage` events (`task_started`→`task_completed`+payload), fully seamless,
  real-time. **Third-party BYO** tasks: redirect + completion-code + min-time (the
  Prolific model), since a cross-origin page's DOM is unreadable.
- **UX rule:** closing the overlay early = no completion, no payout, resumable. The
  payout seal fires only on a server-verified completion returning to Senu.

## 9. Refuse list (auto-fail in review)

- ❌ Confetti, coin-drop animations, press-squish, or heavy haptics near money (casino read).
- ❌ Diyas / kolam / temple / rangoli / gold-gradient ornament. Culture = palette + native type + metaphor only.
- ❌ Payout-green used for anything but confirmed money. Marigold > 12% of a screen.
- ❌ Lime in the logo/mark, on any participant surface, or anywhere but the admin live accent; maroon in admin. (Quarantine is CI-enforceable.)
- ❌ Drop-shadows on receipt / OTP / earnings tape / admin / chrome.
- ❌ Display type > 44px or > 700 weight. Two similar sans paired.
- ❌ Forcing Tamil by default or bilingual stacking. English is default; Tamil is opt-in (§3). Receipt that looks like a fake-Paytm screenshot.

## 10. Open questions (carry into build)

1. **Receipt fidelity** — benchmark against 3-4 real Razorpay/UPI confirmations (UTR
   format, masked-VPA convention, seal weight) before build.
2. **Anek Tamil hinting** at 16px on a real sub-₹6,000 Android over 3G — validate or
   commit to Mukta Malar fallback for long Tamil prose.
3. **Lime/maroon quarantine** — make it a CI lint, not a guideline.
4. **Marigold vs warn** on a real low-end LCD in sunlight — verify hue separation holds.
5. **DPDP consent surface** — gated on the legal read (PLAN.md validation #14);
   reserve space for a fuller consent record than one checkbox.
6. **Dark mode scope** — confirm in or out of Phase 1.
7. **Task-card illustrations** — explicit asset brief (palette+type+metaphor only)
   before any illustrator starts; highest kitsch-risk surface.
8. **Billing currency / FX** — customer billing may be USD (Sidira is a US entity)
   while participant payouts are ₹ via UPI. Decide the billing currency, where FX
   sits, and whether the spread is a margin source. Discounts apply in billing currency.
