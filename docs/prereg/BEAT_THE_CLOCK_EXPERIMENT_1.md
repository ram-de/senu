# Pre-registration — Beat the Clock, Experiment 1 (E2 savings framing)

> **Status:** pre-registered config + pre-flight (no live launch). The actual run is
> **founder-gated** — Senu is not yet deployed (no DNS / RazorpayX KYC / real student
> cohort / Sidira–Senu data agreement). This document + the checked-in config
> (`BEAT_THE_CLOCK_EXPERIMENT_1` in `@senu/core`, `packages/core/src/beatTheClock.ts`)
> + the pre-flight test (`packages/core/test/beatTheClockValidator.test.ts`) are the
> buildable deliverables of issue **ram-de/senu#116**. The launch step stays open.
> **Pairs with:** Sidira **#478** (the compare-and-score that reads the `ab_outcome`
> data product this experiment emits) and **ram-de/sidira-simulator#484**.
> **Locked:** before any data is observed. Do not edit after launch except by amendment.

## 1. What this is (read first)

The **inaugural** Beat the Clock A/B. Beat the Clock is the single-session,
2-minute (default, #130), pure-cash timed-deal game (template `beat_the_clock.v1`): a participant
faces a feed of cash "deals" that each cost real in-session **time** to claim; the
pool collectively needs more time than the session allows, so every claim is a real
opportunity-cost decision. The realized payout is `clamp(sum(claimed valuePaise),
₹20, ₹60)`, computed server-side and **independent of the arm** (the payout
firewall, design §9). The blinded A/B layer changes **only presentation**.

This experiment runs **one** of the five locked presentation levers (design §8) as
the manipulation. Everything else (the deal pool, the session length, the payout
window) is template-pinned and held constant across arms.

## 2. Hypothesis

> Showing a **savings frame** on every deal card — a "Save ₹X" pill plus an enlarged
> ₹ value (the **E2** lever) — increases the **session-level conversion rate**: the
> fraction of participants who clear the guaranteed floor by genuinely engaging with
> the deals (the binary primary outcome `converted`).

The intuition (design §8): E2 makes the upside of acting salient on every card, so
more participants are nudged from near-floor / passive play into active claiming.
Its stated effect is "↑ **overall** claim rate" — a session-level push that maps
directly onto the session-level binary `converted`.

## 3. Why E2 (and not E1 or a hard lever)

The task selects the cleanest of the five locked levers for a **directional
`converted`** prediction:

| Lever | Stated effect | Maps to `converted`? |
|-------|---------------|----------------------|
| **E2 savings framing** *(chosen)* | ↑ **overall** claim rate | **Cleanly** — session-level, same grain as the outcome |
| E1 urgency badge | ↑ claims of **one** badged deal | Indirectly — its natural effect is on *which* deal is claimed, not session-level conversion |
| H1 value vs efficiency sort | ambiguous | direction not predictable (high-signal test for later) |
| H2 calm vs loud timer | ambiguous (FOMO ↑ vs choking ↓) | direction not predictable |
| H3 decoy | ambiguous, fragile under time pressure | direction not predictable |

The three **hard** levers are deliberately reserved — their whole value is that
humans *can't* call their direction, so they are the high-signal calibration tests
once volume is flowing. The inaugural run wants a clean, easy-to-predict
**sanity-check** effect that confirms the whole pipeline (assignment → game →
payout firewall → export → Sidira score) end to end. E2 is that lever.

## 4. Arms (role-named, design §11)

Server-assigned, blinded, sticky; the participant never knows an arm exists. Both
arms pay the **same in expectation** — only presentation differs.

| Arm | Role | Lever | Difference from control |
|-----|------|-------|-------------------------|
| `control` | `baseline` | value sort, calm timer, **no** savings pill | — (the neutral baseline) |
| `treatment` | `manipulation` | value sort, calm timer, **`savingsFraming: true`** | the **single** change: the "Save ₹X" pill + enlarged ₹ |

Exactly **one** effective presentation facet differs (`savingsFraming`). Sort mode,
timer style, urgency badge, and decoy are identical (all neutral) across arms. The
arm carries **no** payout knob: realized ₹ is computed from the claimed deals and
the arm-invariant `payoutBounds` only — the firewall holds structurally.

## 5. Predicted direction (the Sidira-side prediction the calibration scores)

> **`treatment` > `control`** on `converted`.
> **Predicted lift ≈ +7 percentage points** (e.g. control ≈ 0.70 → treatment ≈ 0.77).

This is the signed directional prediction Sidira's simulator emits *before* the run;
Sidira #478 compares it against the **observed signed lift** from this experiment's
`ab_outcome` export and scores the **direction** (not the magnitude). The +7pp figure
is the planning MDE, not a point estimate — the scored claim is the **sign**.

## 6. Primary outcome & data product

- **Primary outcome:** `converted` — binary; did the participant clear the
  guaranteed floor by genuine engagement.
- **Metric:** `conversion` (carried verbatim, never relabelled).
- **Export:** the `beat_the_clock.v1` behavior schema's **`ab_outcome`** data product
  — `{ metric: "conversion", primaryOutcome: "converted", armField: "arm" }`. This is
  the exact shape Sidira #478 reads, uniformly with Guess the Price (arm +
  conversion outcome, nothing else). The pre-session **persona profile**
  (`budgetPressure`, `shoppingStyle`, `riskAppetite`) rides the separate
  `personaProfile` product and is a stratification covariate, never the outcome.

## 7. Sample size & power

The blocking power gate is the shared two-proportion, two-sided, 80%-power,
conservative p = 0.5 max-variance sizing (`requiredBeatTheClockSampleSize`).

| Parameter | Value |
|-----------|-------|
| Assumed baseline conversion | ≈ 0.70 (at the 120s default the retuned pool tunes a sincere player to ₹45–60; lazy play stays near the ₹20 floor) |
| MDE (absolute risk difference) | **0.07** (7pp — a realistic large effect for an easy framing lever) |
| Alpha (two-sided) | 0.05 |
| Power | 0.80 |
| Allocation | 50 / 50 (block size 2) |
| **Required total N (gate)** | **1602** |
| **Planned total N** | **1700** (clears the gate with margin) |

The pre-flight test asserts the power gate **ACCEPTS** at the planned N=1700
(`requiredN === 1602`, `1700 ≥ 1602`, `power` check status `pass`, whole checklist
not blocked). Single primary outcome ⇒ **no Bonferroni** (there is one `converted`,
not a battery of k).

## 8. Randomization & blinding

- **Randomization:** deterministic, server-side, sticky per participant; fixed block
  size 2, 50/50 allocation. (Repeat participants, if enabled study-side, keep a
  sticky arm — they never switch condition.)
- **Blinding:** the participant is unaware the A/B exists; the arm is never surfaced.
  The analyst reads only the de-identified per-row export.
- **Persona/behavior firewall:** the persona block is collected **before** the timed
  session (`beat_the_clock.persona.v1`), distinct from the behavior schema
  (`beat_the_clock.v1`); persona is measured independent of the manipulation. The
  pre-flight `firewall_no_leakage` check enforces this.

## 9. Eligibility (quality-as-eligibility)

Beat the Clock has **no separate effort-bonus leg** — engagement *is* the payout.
The attention / response-time / consistency checks are repurposed as an
**eligibility filter** that selects which rows Sidira scores (not a payment gate):

- A **comprehension check** must be passed before the session begins
  (`comprehension_gate`, a hard pre-flight block — present here).
- Rows failing the quality-as-eligibility minimums (the studio's
  `buildEligibilityMinimums`) are **excluded** from the analysis set, applied
  **uniformly across arms** (the filter is arm-blind, so it cannot bias the
  contrast).

## 10. Analysis plan

1. Restrict to **eligible** completions (§9), applied identically to both arms.
2. **Group by `arm`.** Compute the conversion rate `p_arm = mean(converted)` in each
   of `control` and `treatment`.
3. **Observed signed lift** = `p_treatment − p_control`. The pre-registered claim is
   that this is **positive** (treatment higher).
4. **Direction scoring (the calibration):** Sidira #478 compares the **sign** of the
   predicted lift (§5, positive) against the sign of the observed lift. A two-proportion
   z-test at α = 0.05 (two-sided) reports significance, but the **scored unit is the
   sign**, per the Senu↔Sidira contract (directional, not magnitude, not external-validity).
5. The persona profile (§6) is available for pre-registered **stratified** secondary
   reads (e.g. by `budgetPressure`); these are exploratory, not the primary claim.

## 11. Holdout / stopping rule

- **Fixed-N, no peeking.** The analysis is run **once**, after the planned N=1700
  eligible completions are reached. No interim looks at the arm contrast; no optional
  stopping. (This avoids inflating the false-positive rate the α = 0.05 gate assumes.)
- If recruitment stalls below N=1700, the experiment is reported as **underpowered
  and inconclusive** rather than analyzed early — the pre-flight power gate would not
  have accepted a smaller planned N.
- **Holdout:** none beyond the eligibility filter; the entire eligible sample is the
  analysis set. Any deviation from this plan is recorded as a dated **amendment**
  below before unblinding.

## 12. Amendments

- **2026-06-25:** superseded by Experiment 2 (see `BEAT_THE_CLOCK_EXPERIMENT_2.md`) — outcome ceilinged; not for live use.
