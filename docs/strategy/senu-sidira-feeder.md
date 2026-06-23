# Senu as Sidira's behavioral-data feeder (and the "arena-like" feature question)

Status: strategy note (office-hours, 2026-06-22)
Scope: why Senu feeds Sidira, how the integration works, and whether an
LMArena-style pairwise feature is worth adding to Senu.

> This is a NEW Senu-side document. It *references* Sidira's accuracy code by
> name (the conversion calibrator, the benchmark adapter, ticket #222) but does
> not move or copy anything out of the Sidira repo. Those names are pointers,
> not relocated artifacts.

---

## The question that started this

Could Senu extend to do what Arena Intelligence (LMArena / Chatbot Arena) does in
the US — blind pairwise human-preference comparison of AI model outputs,
leaderboards, and private pre-release evals — but for the Indian audience? Senu's
hard asset is a verified, fraud-firewalled, quality-scored panel (starting with
Tamil Nadu college students). That asset is exactly LMArena's structural weakness:
anonymous, free, self-selected, WEIRD-skewed voters.

## The settled framing

- **Senu (core, settled):** a standalone app that collects behavioral / A/B
  experiment data from an Indian audience. It helps Sidira at minimum.
- **The "arena-like" capability:** a potential *add-on feature*, not the core —
  worth it only if it one day exceeds ~50% of revenue.

So the real question is narrow: is an arena-like capability worth adding as a
feature inside Senu?

## Market reality (four cited research sweeps, 2026-06-22)

- **The one proof India-native human eval sells:** Microsoft Research + Karya's
  PARIKSHA — ~90,000 paid human evals, 30 models, 10 Indian languages. Karya
  licenses India-native data to Google and Microsoft across 22 languages.
  (arxiv.org/abs/2406.15053) This is also the entrenched competitor.
- **A free public "Indian Arena" already exists:** AI4Bharat's Indic LLM-Arena
  (launched 2026-11-12), blind pairwise + Bradley-Terry, code-mixed input, backed
  by IIT Madras + Google Cloud + IndiaAI. (ai4bharat.iitm.ac.in)
- **The highest-value buyers build, not buy:** OpenAI's IndQA (Nov 2025) was built
  in-house with 261 Indian domain experts. (openai.com/index/introducing-indqa)
- **Public arenas monetize terribly:** LMArena → Arena Intelligence Inc, ~$1.7B
  valuation but only ~$30M ARR on 5M users. The money is in *private* pre-release
  eval contracts, not public leaderboards.
- **Reachable Indian buyers: ~2–6**, mostly compute-subsidized and cash-poor; the
  ecosystem is wired for free (AIKosh donations + 100% compute subsidy).
- **The buyer's real workaround:** automated benchmarks + LLM-as-judge. Critically,
  LLM-as-judge picks hallucinated answers 87% of the time vs humans' 53% on Indic
  (arxiv.org/abs/2406.15053). Cheap automated proxies are demonstrably wrong.

## Verdict: separate the feature from the business

- **The feature (BUILD, justified):** a pairwise-preference task type — show
  variant A vs B, collect the vetted panel's pick, Bradley-Terry rank. On top of
  Senu's existing task / payout / quality-vector machinery this is one of the
  *cheapest* task types to add, and fully dual-use. Do not build it speculatively;
  build it because there is a guaranteed first customer: **Sidira** (calibration).
  It pays its way internally on day one.
- **The business (DON'T pre-build):** the public leaderboard + B2B eval sales +
  India-Arena brand. It would fight a free government incumbent (AI4Bharat), an
  entrenched panel (Karya), and "LLM-as-judge is good enough" inertia, for ~2–6
  cash-poor buyers who mostly build in-house. Keep it a future *option*: the same
  pairwise task type built for Sidira *is* the latent arena product. Bolt on the
  leaderboard/GTM only if real external pull (or the >50%-revenue signal) appears.

## Integration architecture: how Senu feeds Sidira

The connection is **not a code merge** — Senu and Sidira stay separate products
behind the firewall. The seam is a shared experiment spec plus a results handoff.

### Sidira already built the socket; it is waiting for data

Sidira's simulation engine produces a directional lift it is honest about being
only half-trustworthy. Its conversion-calibrator module
(`backend/sidira_simulator/services/conversion_calibrator.py`, agent-behavior-spec
#221/#222) states: the raw paired lift is "honest as a rank/direction signal, but
its MAGNITUDE is uncalibrated." The fix is a learned shrinkage layer that maps the
raw synthetic lift onto the real-world effect-size scale, **fit against the
benchmark's predicted-vs-actual outcome pairs** — and "that fit is #222-gated: it
needs the Tier-0 benchmark's outcome data, which does not exist yet." The module
ships only the seam (a no-op `IdentityCalibrator`); a fitted calibrator drops in
"behind `resolve_conversion_calibrator()` WITHOUT touching the elicitation or
scoring call sites."

**Senu is the supply of exactly those predicted-vs-actual outcome pairs.**

### Three mechanisms (first two already socketed in Sidira)

1. **Directional benchmark** — "does the sim predict the right direction?" Senu runs
   a real A/B on the panel; compare its winning side to the sim's predicted winner.
   The existing directional-accuracy work, but with made-to-order experiments
   instead of scavenged public archives.
2. **Magnitude calibration (#222)** — the conversion calibrator needs
   `(predicted lift, actual lift)` pairs to learn the shrinkage that turns
   "direction only" into a real effect-size number. Senu produces the `actual`
   half. The slot is built and empty; Senu fills it.
3. **Persona grounding (later)** — real panel behavior tunes the synthetic persona
   packs so the agents behave more like real people. Downstream of 1 and 2.

### The seam: a made-to-order `BenchmarkCase` factory

Sidira's benchmark adapter (`schemas/benchmark.py`, #222) already defines a
`BenchmarkCase`: control state, treatment state, the `(Capability, Hypothesis)`
pair, and "ground-truth outcomes ride along on the case so the eval can score
predicted-vs-observed lift." Today those cases come from scavenged public archives
(Upworthy CTR — a null; Hillstrom — refuted), which are the wrong regime.

Senu becomes a made-to-order source of those cases:

1. **Sidira designs the experiment** (its core job): control variant, treatment
   variant, predicted outcome.
2. **The same spec is handed to Senu as a study.** Senu runs it on real humans and
   measures the real outcome.
3. **The measured outcome rides back on the case** → feeds the directional
   benchmark *and* the calibrator fit.

One spec, two consumers (the simulator and real humans), one comparison.

### Why this is the actual unlock

Sidira's accuracy work is starved for the right data. The public archives it has
had to scavenge are the wrong regime and have come back null or refuted, and real
product-change A/B data is scarce. Senu ends the scarcity — it lets Sidira
*commission* in-scope, product-change ground truth on demand, including the hard
counter-intuitive cases that actually test whether the sim beats obvious priors.
The work shifts from "find a dataset" to "order one."

### One honest caveat

Senu's panel is TN college students, not Sidira customers' populations. So Senu
calibrates the engine's *general* human-fidelity (does the sim track real human
direction and magnitude at all — the existential question) and any India-facing
experiments. Per-customer-population validation stays a separate step. A
Senu-fit calibrator must not silently claim it speaks for a specific customer's
users.

## The next concrete action

Before building any feeder plumbing, run **one manual end-to-end calibration
probe**: take one stimulus pair Sidira has already simulated, ask ~50 panel members
which they prefer, and compute one number — did the humans prefer the same
direction Sidira predicted? That single sign-agreement result is the first real
`(predicted, actual)` pair the conversion calibrator has ever seen; #222 is
currently at zero.

The manual pairwise mechanic: show variant A and variant B (two tasks or one task
showing both), randomize which side is labeled first, collect each rater's pick,
join on rater id, count which variant won; sign-agreement = did the panel's winner
match the sim's predicted winner.

Precondition: this assumes a live, payable panel. Senu is not deployed yet (DNS /
hosting / CI / RazorpayX KYC / WhatsApp approval / real TN cohort are all
founder-gated), so the probe is the first *post-launch* experiment — or run the
same pairwise probe through an already-available channel to de-risk the thesis
before Senu is live.
