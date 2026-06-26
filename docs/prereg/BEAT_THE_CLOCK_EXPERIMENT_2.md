# Pre-registration — Beat the Clock, Experiment 2 (H2 loud-timer; continuous earned-₹ outcome)

> **Status:** pre-registered config + pre-flight (no live launch). The actual run is
> **founder-gated** — Senu is not yet deployed (no DNS / RazorpayX KYC / real student
> cohort / Sidira–Senu data agreement). This document + the checked-in config
> (`BEAT_THE_CLOCK_EXPERIMENT_2` in `@senu/core`, `packages/core/src/beatTheClock.ts`)
> + the pre-flight test (`packages/core/test/beatTheClockValidator.test.ts`) + the
> non-ceiling simulation (`packages/core/test/beatTheClockSim.test.ts`) are the
> buildable deliverables of issue **ram-de/senu#116**. The launch step stays open.
> **Pairs with:** Sidira **#478** (the compare-and-score that reads the `ab_outcome`
> data product this experiment emits) and **ram-de/sidira-simulator#484**.
> **Supersedes:** `BEAT_THE_CLOCK_EXPERIMENT_1.md` (its outcome was ceilinged; see §13).
> **Locked:** before any data is observed. Do not edit after launch except by amendment.

## 1. What this is (read first)

The (re-baselined) inaugural Beat the Clock A/B. Beat the Clock is the single-session,
2-minute (default, #130), pure-cash timed-deal game (template `beat_the_clock.v1`): a
participant faces a feed of cash "deals" that each cost real in-session **time** to
claim; the pool collectively needs more time than the session allows, so every claim
is a real opportunity-cost decision. The realized payout is `clamp(sum(claimed
valuePaise), ₹20, ₹80)`, computed server-side and **independent of the arm** (the
payout firewall, design §9). The blinded A/B layer changes **only presentation**.

> **Payout uplift (V2 pool, 2026-06-25).** The deal pool was version-bumped
> `BEAT_THE_CLOCK_DEALS_V1 → BEAT_THE_CLOCK_DEALS_V2`: every deal value scaled ≈1.3×
> (rounded clean) and the cap raised ₹60→₹80, lifting the **mean realized payout from
> ≈₹33 to ≈₹43** to make recruiting more attractive. The uplift is applied **from the
> top** (deal values + cap), NEVER by raising the **₹20 floor** — because the registered
> hypothesis is *loud → lower earnings*, a higher floor would CENSOR the downside
> (floored players can't show the drop). Raising from the top instead **reduces
> floor-bunching** (sim: 28% → 24%), which OPENS the downside — strictly better for
> detecting the effect. One constant scales every value, so the ₹/second **rank order
> is preserved** (H1 value-vs-efficiency structure unchanged) and `timeCostS` are
> untouched (total 292s ≫ 120s — opportunity-cost premise intact). The arm-invariant
> clamp, firewall, and randomization are unchanged.

Experiment 2 exists to fix **two scientific-validity flaws** an external review found
in Experiment 1 BEFORE any data was collected:

1. **A ceilinged outcome.** Exp 1's primary `converted = claims.length > 0` clears at
   ≈100% — banking the ₹20 floor takes ~3 fast deals in ~30s of a 120s session — so
   there is no variance for any lever to move. **Fix:** a CONTINUOUS, variance-bearing
   outcome (§4).
2. **An intentionally obvious lever.** Exp 1's E2 savings-framing was a self-described
   sanity check; a correct prediction is uninformative. **Fix:** a counter-intuitive
   lever whose direction humans cannot reliably call (§5).

Everything else (the session length, the leakage firewall, the server-side arm
assignment, the arm-invariant payout function) is template-pinned and **UNCHANGED**
from Experiment 1. The deal pool + payout window were re-baselined for the V2 uplift
above (a recruiting-economics change applied from the top, not a change to the
manipulation, the firewall, or the experimental design).

## 2. The three artifacts (read carefully — Experiment 1 conflated two of them)

This experiment hard-separates **THREE** artifacts. Experiment 1's §5 wrongly called
the registered direction "the Sidira-side prediction the calibration scores,"
conflating the team's human prior with the engine's prediction. This document does
**not** repeat that. The three are kept structurally distinct:

1. **The sealed HUMAN-TRUTH HYPOTHESIS** — our genuine team prior about how REAL
   players behave (§5). It is registered for scientific discipline (to prevent
   post-hoc storytelling and to document that the effect is counter-intuitive). **It
   is NOT the scoring target.**
2. **The ENGINE's BLIND prediction** — Sidira predicts the sign of the effect
   INDEPENDENTLY, without seeing the game data, locked before unblinding (§6).
3. **The MEASURED TRUTH** — the observed signed mean difference from the run (§11).

> **WIN CONDITION = the engine's blind prediction (artifact 2) matches the measured
> truth (artifact 3).** NOT (2) vs (1). NOT (1) vs (3). The human hypothesis is the
> pre-registered prior for discipline; the **calibration scores the engine against
> reality**. **Nobody authors the engine's prediction to match the human hypothesis,
> and nobody authors the human hypothesis to match the expected engine output.** The
> two are produced by different parties under separation and locked before unblinding.

## 3. Arms (role-named, design §11) — the counter-intuitive lever

Server-assigned, blinded, sticky; the participant never knows an arm exists. Both
arms pay the **same in expectation** — only presentation differs.

| Arm | Role | Lever | Difference from control |
|-----|------|-------|-------------------------|
| `control` | `baseline` | value sort, **calm** timer, nothing else | — (the neutral baseline) |
| `treatment` | `manipulation` | value sort, **loud** timer (`timerStyle: "loud"`) | the **single** change: the large, pulsing, red "Hurry!" timer (the **H2** lever) |

Exactly **one** effective presentation facet differs (`timerStyle: calm → loud`).
Sort mode, savings framing, urgency badge, and decoy are identical (all neutral)
across arms. **The arm carries NO payout knob:** realized ₹ is computed from the
claimed deals and the arm-invariant `payoutBounds` only — the firewall holds
structurally (`computeBeatTheClockPayout` takes no arm input).

## 4. Primary outcome — CONTINUOUS realized ₹ (the ceiling fix)

- **Primary outcome:** **`earnedPaise`** — the CONTINUOUS realized clamped ₹
  (`payout.payoutPaise`, in paise), **SERVER-DERIVED** from the arm-invariant payout.
  The client's `converted` boolean is no longer trusted as the outcome; the scored
  number is the server's payout computation. Scored on the **SIGNED MEAN DIFFERENCE**
  `mean(earnedPaise | treatment) − mean(earnedPaise | control)`.
- **Sign-binary companion:** **`earnedAboveBar`** = `payoutPaise >= BTC_EARNED_ABOVE_BAR_PAISE`
  (the **BAR = ₹43 / 4300 paise**, fixed + pre-registered in code — the ≈50/50 split
  point of the V2 realized-₹ distribution, re-centred from the V1 ₹30 bar after the
  payout uplift lifted the mean to ≈₹43). This is the directional sign-proportion read
  alongside the continuous primary. It is **NOT** "≥1 claim" (that ceilings at ~100%).
- Both `earnedPaise` and `earnedAboveBar` are **server-derived** (from the trusted,
  arm-invariant payout), written to the behavior `values`, and exported.
- **Metric:** `conversion` (carried verbatim, never relabelled).
- **The by-arm difference in `earnedPaise` IS the measured effect — and that is
  CORRECT.** The lever changes WHICH deals people claim → changes `earnedPaise` by
  arm. The payout FUNCTION stays arm-invariant (same claims → same ₹). This by-arm
  earnedPaise difference is the SIGNAL, not a firewall breach.

### 4.1 Export (the `ab_outcome` data product)

The `beat_the_clock.v1` behavior schema's **`ab_outcome`** data product now carries
`outcomeType: "continuous"`, the continuous primary `{ primaryOutcome: "earnedPaise",
outcome: <paise> }`, AND the binary sign-companion `{ binaryOutcomeField:
"earnedAboveBar", binaryOutcome: <bool> }`, under `metric: "conversion"`, plus the
assigned `arm`. Guess the Price and the battery are **unchanged** — they keep the
default binary shape (`outcomeType` absent), so this extension does not regress them.
The pre-session **persona profile** (`budgetPressure`, `shoppingStyle`,
`riskAppetite`) rides the separate `personaProfile` product (a stratification
covariate, never the outcome). The payout-audit fields stay flat. The persona/abOutcome
firewall separation is preserved.

## 5. The sealed HUMAN-TRUTH HYPOTHESIS (artifact 1 — our genuine prior, NOT the scoring target)

> **`treatment` (loud) < `control` (calm) on `earnedPaise`**
> (and correspondingly **lower `P(earnedAboveBar)`**).

**Grounding.** Under a loud / pulsing "Hurry!" timer, panic and cognitive load push a
player to impulsively **START a big, slow deal** (Family Pack ₹45 / 90s, Mega Combo
₹33 / 55s) and then **ABANDON it** when the clock expires (the trace's
`abandonedDealId`) — burning session time for ₹0, plus a general choking / narrowed
attention under pressure. Net: lower realized ₹ in the loud arm.

**Honest equipoise.** This is a **genuine but MILD lean**, registered in real
equipoise. The competing view is defensible: the pool's *fast* deals are the
high-efficiency ones (Quick Grab ₹7 / 8s, Flash Deal ₹8 / 10s), so panic-grabbing the
quick wins could be *efficient* and even raise realized ₹. The effect is
**counter-intuitive**: the naive call is "urgency → more claiming → more money," and
we are registering the *opposite* lean — a refutable hypothesis, fixed before data,
to document that the direction is genuinely hard to call.

**This hypothesis is registered for scientific discipline only. It is explicitly NOT
the calibration's scoring target** (see §2). Sidira's engine is not shown this
hypothesis, and this hypothesis is not authored to match any expected engine output.

## 6. The ENGINE's BLIND prediction (artifact 2 — the scoring target's left-hand side)

Sidira's simulator predicts the **sign** of `mean(earnedPaise | treatment) −
mean(earnedPaise | control)` **INDEPENDENTLY**, from the game/task description WITHOUT
seeing this experiment's data, and **locks it before unblinding**. This blind sign is
the prediction the calibration scores. It is produced under role separation: nobody
authors it to match §5, and §5 is not authored to match it.

## 7. Sample size & power — the mean re-size

The primary is now a **CONTINUOUS two-sample MEAN test**, so the gate is sized by
`requiredBeatTheClockMeanSampleSize` (the two-proportion helper is retained for the
binary companion only — the statistics share `zTwoSided` / `Z_080`; only the variance
term differs, σ² for a mean vs p(1−p) for a proportion).

| Parameter | Value |
|-----------|-------|
| Outcome SD `σ` (from the sim) | **1864 paise (₹18.64)** — measured by `beatTheClockSim.test.ts` over the **V2** pool at 120s (rose from V1 ₹12.48 because the values scaled up) |
| MDE (mean difference, paise) | **450 paise (₹4.50)** — re-scaled with σ: a *proportional* loud effect on the higher-mean (₹43) distribution lands a larger absolute paise shift (V1 was ₹3 on the ₹33 mean) |
| Alpha (two-sided) | 0.05 |
| Power | 0.80 |
| Allocation | 50 / 50 (block size 2) |
| **Required total N (gate)** | **540** (per-arm 270 = ⌈(1.96+0.8416)² · 2σ² / Δ²⌉) |
| **Planned total N** | **1116** (clears the gate with wide margin) |

> **Why N barely moved.** σ rose ≈1.49× (1248→1864) but the MDE was re-scaled with it
> (₹3→₹4.50, ≈1.5×); since requiredN ∝ σ²/Δ², the two scalings nearly cancel and the
> required N stays ≈540 (V1 was 544). Had the MDE been held at the absolute ₹3, the
> larger σ would have pushed requiredN to ≈1214 — so the proportional re-scale is what
> keeps the planned N=1116 comfortably powered.

The pre-flight test asserts the power gate **ACCEPTS** at the planned N=1116
(`requiredN === 540`, `1116 ≥ 540`, `power` check status `pass`, whole checklist not
blocked) and **BLOCKS** when the `earnedPaise` SD is not supplied (a continuous primary
can never be mis-sized as a proportion by accident). Single primary outcome ⇒ **no
Bonferroni**.

## 8. The non-ceiling evidence (the outcome is NOT piled at a bound)

The deterministic, seed-free simulation (`beatTheClockSim.test.ts`) plays a spread of
synthetic players (an effort × greed grid — NO `Math.random`) against the REAL
`BEAT_THE_CLOCK_DEALS_V2` pool at 120s, through the SAME `computeBeatTheClockPayout`
the server uses, and measures the `earnedPaise` distribution:

- **`earnedAboveBar` (₹43 bar) splits ≈ 49%** — within 35–65% (right at the 50/50
  split point), **NOT ~100%** like the old `converted`. (The same sim shows the old
  "≥1 claim" rate at > 90% — the ceiling Experiment 2 removes.)
- **`earnedPaise` SD ≈ ₹18.64 (1864 paise)**, mean ≈ ₹43 — genuine spread, with
  neither the floor nor the cap holding a majority of the mass. This σ is the σ in §7.
- **Floor-bunching ≈ 24%** (down from V1's ≈28%) and **cap-bunching ≈ 4.5%** (≤ ~8%) —
  the uplift opened the downside without re-ceilinging the top (§1 uplift rationale).

The ₹43 BAR was chosen *because* it is the ≈50/50 split point of the V2 realized-₹
distribution (sim sweep: ₹42→50.8%, ₹43→49.0%, ₹44→47.8%), maximising the binary
companion's variance. It was re-centred from the V1 ₹30 bar after the payout uplift
shifted the whole distribution up (mean ₹33→₹43).

## 9. Randomization & blinding (UNCHANGED from Experiment 1)

- **Randomization:** deterministic, server-side, sticky per participant; fixed block
  size 2, 50/50 allocation. Repeat participants (if enabled study-side) keep a sticky
  arm — they never switch condition.
- **Blinding:** the participant is **unaware the A/B exists**; the arm is never
  surfaced, not even after completing. The analyst reads only the de-identified
  per-row export.
- **Persona/behavior firewall (UNCHANGED):** the persona block is collected **before**
  the timed session (`beat_the_clock.persona.v1`), distinct from the behavior schema
  (`beat_the_clock.v1`); persona is measured independent of the manipulation. The
  pre-flight `firewall_no_leakage` check enforces this.
- **Server-side arm assignment + arm-invariant payout (UNCHANGED):** the arm is
  assigned server-side from the token, never chosen client-side; the payout function
  takes no arm and is provably arm-invariant (`beatTheClockPayout.test.ts`).

## 10. Eligibility (quality-as-eligibility) — UNCHANGED

Beat the Clock has **no separate effort-bonus leg** — engagement *is* the payout. The
attention / response-time / consistency checks are repurposed as an **eligibility
filter** that selects which rows Sidira scores (not a payment gate):

- A **comprehension check** must be passed before the session begins
  (`comprehension_gate`, a hard pre-flight block — present here).
- Rows failing the quality-as-eligibility minimums are **excluded** from the analysis
  set, applied **uniformly across arms** (the filter is arm-blind, so it cannot bias
  the contrast).

## 11. Analysis plan — the MEASURED TRUTH (artifact 3)

1. Restrict to **eligible** completions (§10), applied identically to both arms.
2. **Group by `arm`.** Compute `mean(earnedPaise)` in each of `control` and
   `treatment` (and, secondarily, `P(earnedAboveBar)`).
3. **Observed signed mean difference** = `mean(earnedPaise | treatment) −
   mean(earnedPaise | control)` — **the MEASURED TRUTH**. A Welch two-sample t-test on
   `earnedPaise` at α = 0.05 (two-sided) reports significance; the directional
   companion `P(earnedAboveBar)` is read via a two-proportion z-test.
4. **Direction scoring (the calibration):** Sidira #478 compares the **sign** of the
   **engine's blind prediction (§6)** against the **sign of the measured mean
   difference (this section)**. **The scored unit is the sign**, per the Senu↔Sidira
   contract (directional, not magnitude, not external-validity). **WIN = the engine's
   blind sign matches the measured sign** — NOT a comparison to the human hypothesis
   (§5), which is the registered prior only.
5. The persona profile is available for pre-registered **stratified** secondary reads
   (e.g. by `budgetPressure`); these are exploratory, not the primary claim.

### 11.1 Holdout / stopping rule

- **Fixed-N, no peeking.** The analysis is run **once**, after the planned N=1116
  eligible completions are reached. No interim looks at the arm contrast; no optional
  stopping (this avoids inflating the false-positive rate the α = 0.05 gate assumes).
- If recruitment stalls below N=1116, the experiment is reported as **underpowered and
  inconclusive** rather than analyzed early — the pre-flight power gate would not have
  accepted a smaller planned N.
- **Holdout:** none beyond the eligibility filter; the entire eligible sample is the
  analysis set. Any deviation is recorded as a dated **amendment** below before
  unblinding.

## 12. Payout-backing honesty

The real-money rail is **NOT yet backed**: there is no RazorpayX KYC and Senu is not
deployed. The pilot is **founder-gated** and **does NOT promise real ₹** until that
backing exists. The participant-facing copy makes no real-₹ delivery guarantee, and
RazorpayX is not wired here (an ops / founder step). The choice-linked payout
computation is real and arm-invariant; what is not yet real is the *settlement rail*
behind it.

## 13. Relationship to Experiment 1

Experiment 1 (`BEAT_THE_CLOCK_EXPERIMENT_1.md`) is **superseded** and **not for live
use**: its primary outcome (`converted = claims.length > 0`) was ceilinged at ≈100%,
and its lever (E2 savings framing) was a self-evident sanity check. Its file carries a
single dated amendment line recording this supersession; it is otherwise unedited
(the locked record stands). This document is the live pre-registration.

## 14. Amendments

- **2026-06-25 (pre-data, before any launch):** **Payout uplift, applied from the top.**
  Bumped the trust-root deal pool `BEAT_THE_CLOCK_DEALS_V1 → BEAT_THE_CLOCK_DEALS_V2`
  (every deal value scaled ≈1.3×, rounded clean; ₹/second rank order preserved;
  `timeCostS` unchanged) and raised the payout cap **₹60 → ₹80**; the **₹20 floor is
  unchanged**. This lifts the mean realized payout **≈₹33 → ≈₹43** for recruiting, while
  *reducing* floor-bunching (sim 28% → 24%) so the loud→lower-earnings downside is less
  censored — strictly better for detecting the registered effect. Re-derived from the
  V2 sim at 120s: **σ 1248 → 1864 paise**, **BAR re-centred ₹30 → ₹43** (the new ≈50/50
  split point), **MDE re-scaled ₹3 → ₹4.50** (proportional to the higher mean), so the
  **required N stays ≈540** and the **planned N=1116** remains comfortably powered. The
  arm-invariant clamp, the persona/behavior firewall, server-side arm assignment, and
  randomization are **UNCHANGED**. Amended before unblinding and before any data.
