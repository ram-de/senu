# Respondent Quality: A Scoring & Targeting System for Senu
### Two-Council Design (Claude + Codex), grounded in the current schema

**Prepared for:** Founder, Senu
**Date:** 22 June 2026
**Method:** Two independent advisory councils on the identical brief. **Council A (Claude)** =
three seats (survey methodologist / psychometrician; trust & scoring-systems engineer; marketplace
matching/targeting strategist) plus a codebase-grounding pass over the real schema. **Council B
(Codex / OpenAI)** = a three-panelist memo (survey methodologist, trust-systems engineer,
marketplace strategist). Neither saw the other's work. Two model families and six expert seats
independently converged on the same architecture, the same scoring math, and the same contrarian.

---

## The core principle (unanimous): fitness, not rank

Every seat rejected a single 0–100 score for the same reason the founder did: it collapses
orthogonal constructs (attention, language, richness, cultural salience, reliability, fraud risk,
device) into one ladder, and it *defines away* the founder's premise. There are no good/bad users
because **"quality" is study-relative** — the respondent who scores low on open-text may score high
on reaction-time; the Tamil-monolingual numerate respondent is the *only* fit for a Tamil
cultural-norm study. So the design is two objects:

1. a **respondent quality vector** (per-dimension `mean` + `confidence`), and
2. a **study targeting spec** (weights, minimums, quotas, exploration),

joined by a **matching engine**. The score's job is *routing*, never *judgment*.

A critical separation both councils insisted on: **fraud-risk gates protect the marketplace;
quality vectors allocate opportunity.** They are different systems. A low attention score routes you
elsewhere; a `phone_dup` cluster limits paid exposure. Never conflate them.

---

## 1. The redesigned one-time onboarding flow

Current flow: splash/lang → phone → WhatsApp OTP → college/demographics (`college`, `collegeType`,
`year`, `city`, `lang`) → UPI + combined 18+/DPDP consent + `whatsappAlertsOptIn`. Keep all of it;
add a **profiling consent card** and a **~2-minute calibration micro-task**. Budget ≤ 5–7 min,
Tamil/English toggle from screen one, audio-playback for low-literacy, never framed as an "exam."

| Step | Add / change | Yields (seeds) |
|---|---|---|
| 1 Phone OTP + device | Passively capture device class, network roughness, UI language | identity-confidence + device-stability + language seeds |
| 2 **Consent (split cards)** | Plain-language: "we verify you're human," "we build a private study-fit profile," "buyers get anonymized grouped data — never your phone/UPI," "withdraw anytime." Name **"profiling for study eligibility and fraud prevention"** explicitly (DPDP automated-profiling requirement). Keep 18+ hard gate. | DPDP-valid profiling consent |
| 3 College/UPI | Add college **typeahead + "not listed"** so small colleges aren't punished | demographic cell, payout readiness, dup-risk |
| 4 **Calibration micro-task** (~2 min, randomized from a localized item bank) | 4 item types: (a) **instruction-following** ("tap the option that says mango") → protocol adherence; (b) **cultural-judgment** (2–3 TN scenarios, *no correct answer*) → local-context salience + consistency; (c) **open-text probe** ("in 1–2 sentences, how do students decide to join a paid study?") → expressive richness + language comfort + gibberish flag; (d) **trade-off micro-choice** (time/money/privacy) → deliberateness | weak priors on 4–5 dimensions |
| 5 Preferences | language comfort, task-length preference, availability windows, media/data-OK, alerts opt-in (separate, default-off) | matching constraints + burnout controls |
| 6 First feed | First tasks include a **calibration-shadow** embedded in real paid work; never say "you scored low," only "we'll show studies that fit you." | begins the behavioral posterior |

---

## 2. The quality vector (reconciled across both councils)

Each dimension stores `{mean, confidence, last_observed_at, source}`. **Low != bad — it routes.**

| Dimension | What it measures | Onboarding proxy | Behavioral refiner (already captured) | Predicts fit for |
|---|---|---|---|---|
| **Identity confidence** | one unique payable human | OTP, phone/VPA-hash uniqueness, device baseline | `phone_dup`/`vpa_dup`/`device_dup`/`velocity`, payout anomalies | any paid study; high-stakes buyer work |
| **Protocol adherence** | follows instructions/protocol | instruction item, valid form completion | `attentionPass`, `payloadChecksum` validity, valid `arm`, rejected attempts | experiments, longitudinal, audits |
| **Attentive deliberateness** | plausible effort vs task | calibration latencies | `durationS` vs per-study distribution, `too_fast`, straight-lining | surveys, preference elicitation, qual eval |
| **Language comfort (Tamil / English, separate axes)** | practical fluency per language | chosen language + open-text quality | per-language completion rate, buyer quality labels | translation, bilingual/cultural eval |
| **Expressive richness** | useful free-text | open-text specificity/coherence | payload text length/entropy, buyer ratings, duplicate text | RLHF-style evals, cultural explanations, qual panels |
| **Local-context salience** | lived TN student/city familiarity | scenario judgments + demo cell | performance on local cultural tasks | India-specific alignment, slang, social-norm studies |
| **Reliability / show-up** | starts & finishes predictably | availability, onboarding smoothness | attempt issued→completed ratio, expiries, cadence | time-sensitive launches, quota deadlines |
| **Device / session stability** | completes heavy tasks | device/network baseline | abandonments, missing checksum, expired tokens | media tasks, long sims |
| **Experimental neutrality** | clean for randomized arms | (seeded neutral) | `arm` balance, repeat-exposure avoidance | Mode B experiments, Sidira sims |

Demographics (`collegeType`, `city`, `year`, `lang`) are **quota/context variables, NOT quality
dimensions** — both councils were emphatic: never let college prestige become a hidden quality proxy.

---

## 3. The scoring model (ship the simple Bayesian one)

Both councils independently specified **Beta-Binomial with shrinkage to the demographic-cell mean**.
Onboarding seeds *weak* priors; verified completions update *strong* posteriors.

```
cell_mean  = (n_cell·hist_cell_mean + k_global·global_mean) / (n_cell + k_global)
prior_mean = (k_cell·cell_mean + k_onboard·onboard_score) / (k_cell + k_onboard)

a0 = 1 + k_seed·prior_mean          # k_seed small (2–4): onboarding can NEVER permanently label
b0 = 1 + k_seed·(1 − prior_mean)

per completion (signal o_d in [0,1], reliability weight w):
  decay = exp(−days_since_last_update / half_life_d)
  a' = 1 + decay·(a−1) + w·o_d
  b' = 1 + decay·(b−1) + w·(1−o_d)
  mean       = a' / (a'+b')
  confidence = 1 − exp(−(a'+b'−2)/n_conf_d)        # grows with effective sample size
```

Key rules both seats converged on:

- **Confidence is surfaced separately from the point estimate.** A fresh 5-min respondent
  (`nEff≈0`) is mechanically distinguishable from a 200-completion veteran. This is the "no good/bad
  users" guarantee — new users aren't *bad*, they're *uncertain*.
- **Fraud flags are reliability weights, not just blockers.** Any `fraudFlags` row → `w → ~0.1`
  (down-weight, don't discard — Huber-style). `too_fast`/`velocity` → `w → 0`. `attention_fail` → a
  direct `o_d = 0` on protocol adherence. Sybil clusters (`device_dup`/`phone_dup`/`vpa_dup`) share
  one down-weighted contribution, not one each.
- **Trait vs state, different half-lives.** Stable traits (language, local-context, numeracy) don't
  decay; behavioral state (attentiveness, reliability, responsiveness) decays with H ≈ 21–60 days,
  reverting toward the cell prior *with lowering confidence* — so a ghosting respondent re-enters
  exploration rather than carrying a stale 0.9. Store both `trait_mean` and `recent_mean` where
  relevant.
- **Onboarding scores are clamped** (`nEff ≤ k_seed`, cap `mean ≤ ~0.85` until ≥3 behavioral
  observations). This removes the incentive to game the quiz.
- **Never expose the rubric.** No score shown in the PWA; rotate calibration items from a bank;
  hidden gold/attention checks inside real tasks. If they can't see the gradient, they can't climb it.

---

## 4. The translation / matching layer

A study declares demand as a **targeting spec** over the vector:

```jsonc
{
  "languages": ["ta","en"],
  "demographic_quotas": { "city": { "Chennai": 40, "Madurai": 20 } },
  "quality_weights": { "protocol_adherence":0.25, "language_comfort_ta":0.25,
                       "local_context_salience":0.25, "reliability_recent":0.15,
                       "identity_confidence":0.10 },
  "minimums":   { "identity_confidence":0.70, "protocol_adherence":0.45 },
  "exploration_rate": 0.10,
  "max_tasks_per_user_7d": 4
}
```

**Match score:** `fit = sum_d w_d · calibrated(mean_d) · conf_adj_d`, where
`conf_adj = 0.75 + 0.25·confidence` for soft dims (so new users aren't crushed by uncertainty), and
`mean·conf + floor·(1−conf)` for fraud-sensitive dims (conservative). Selection is **constrained
optimization, not top-N sort**:

- **Exploit (~70%)** — highest fit; the quality the buyer paid for.
- **Explore (~10–20%)** — Thompson/UCB sampling on *high-uncertainty* respondents whose upper
  credible bound clears the gate. **Every booked study funds learning about uncertain users.** This
  is "need for everyone" made mechanical — the niche/untested respondent is pulled *because* she's
  uncertain.
- **Quota-fill (~variable)** — starving cells filled even at lower fit; representativeness is a
  constraint.

Plus **anti-burnout as a first-class term**: `adj_fit = fit · f(days_since_last_match) ·
g(completions_last_7d)`, with per-window caps and rotation by *lower recent earnings*. The
north-star stays **utilization measured as breadth of the active panel** — 90% of people completing
something beats 10% doing everything, because the broad panel absorbs the next weird study and
doesn't churn.

**Same pool, four studies, four orderings:**
(a) Tamil cultural-alignment eval → Tamil comfort + richness + local salience, low `min_conf` + high
exploration; (b) reaction-time game (Mode A/B) → speed + protocol, richness irrelevant; (c)
representative attitudes survey → loose quality gate, tight city/year quotas; (d) longitudinal →
reliability + responsiveness + track record, *excludes the brilliant flake*. The person who's worst
for (d) is often best for (a).

---

## 5. Integration & data model (extends the real schema)

Don't bloat `participants`. Add tables; `verifyCompletion` stays the sole payment authority.

- **`participant_quality_profiles`** — `(participant_id, dimension)` unique; `mean, confidence,
  alpha, beta, trait_mean, recent_mean, last_observed_at, source_mix jsonb`.
- **`quality_observations`** — append-only audit log: `participant_id, study_id?, attempt_id?,
  completion_id?, dimension, signal_kind, value, weight, observed_at, metadata`. (DPDP
  "right to explanation" substrate — every score reconstructible.)
- **`onboarding_calibrations`** — `participant_id, language, item_bank_version, responses jsonb,
  derived_scores jsonb, duration_s`.
- **`study_targeting_specs`** — `study_id, spec_version, quality_weights, minimums, quotas,
  exploration_rate`.
- **`study_invite_decisions`** — `participant_id, study_id, match_score, decision
  (invited|held|exploration|excluded), reason_codes jsonb`.

**Seams:**

- The unused **`participants.trustTier`** becomes a derived *fraud-risk band* (not the quality
  vector).
- `onboarding` writes calibration rows + seeds priors.
- `completionService` (after `verifyCompletion`) emits `quality_observations` and updates profiles
  transactionally/queued.
- `startTask` consults the targeting spec before issuing the attempt token; existing
  `targetCompletions` budget cap and `study_full` refusal are untouched. Matched set seeds the
  **WhatsApp alert fan-out** → alerts go to *matched* respondents, fixing alert fatigue.
- Mode A/B unchanged — assign `arm` *after* the quota slot is claimed, and never let quality
  correlate with arm unless explicitly stratified.
- **`panel.v1` export:** ship coarse, k-anon-safe **quality *bands*** only (`attention_band`,
  `language_fit_band`, `response_richness_band`) — and only when k≥5 still holds. The raw vector,
  fraud detail, identity confidence, and invite-reason codes **stay internal.** This is both a
  re-identification defense and the moat: competitors can copy a CSV schema, not the scoring that
  filled it.
- **Operator console:** a **"Cells" view** (booked demand vs usable supply by language/city/year/
  quality band) and a participant detail showing the vector with confidence + reason codes — never a
  moral label.

---

## 6. Fairness, privacy, failure modes

- **DPDP:** consent must name profiling, automated study-eligibility, fraud prevention, retention,
  withdrawal, anonymized export. No *significant decision* made solely by the score — payouts remain
  HMAC-verified completion events; the score only routes *invitations*. Provide correction/grievance
  paths for demographics/language.
- **Non-discrimination:** demographics are quota/context, not quality. **Audit invite-rate and
  earnings by demographic cell monthly**; if `collegeType` predicts allocation beyond measured
  behavior, the prior is leaking — drop `k_cell`.
- **The failure mode both councils fear most:** buyer pressure collapsing "high quality" into
  *"urban English engineering students."* **That kills Senu's India-native advantage** — the entire
  reason an AI lab can't just use a Western panel. Guard it structurally: rural/Tamil-only/non-elite
  cells get protected exploration budget; the Cells dashboard tracks whether non-WEIRD depth is
  growing or eroding.
- **Cold-start / filter bubble:** weak priors + exploration + periodic adjacent-fit probes, so the
  system learns new dimensions instead of only confirming what it believes.

---

## 7. The contrarian — unanimous across both models and three seats

> **Don't build a better quiz; build a better first week.**

Every methodology and scoring seat, in both councils, independently said the onboarding battery is
the *least* valuable, most gameable signal you'll ever collect. Its only job is a weak
cell-assignment prior. The real, fraud-proof, bias-resistant profile is the **behavioral signature
from genuine paid completions — which Senu already captures** (`durationS`, `attentionPass`,
`payloadChecksum`, fraud flags). So spend the budget making the **first ~3 real tasks deliberately
diagnostic** (one reaction-time, one MCQ, one open-text — gold-anchored, broad-coverage, priced and
routed like real work) whose results *overwrite* the onboarding estimates within day one. Onboarding
gets a blurry prior in 5 minutes; the first week gets a sharp posterior by completion #3. **Senu's
defensible asset is not a clever entrance exam — it's a continuously-updated, privacy-preserving
behavioral measurement + allocation system tied to verified completions and real buyer outcomes.**

---

## 8. Ship path

- **v0 (2–4 weeks):** add `participant_quality_profiles` + `quality_observations`; wire
  `completionService` to derive `protocol_adherence`, `attentive_deliberateness`, `reliability` from
  data already collected (`attentionPass`, `durationS` vs `minTimeS`, attempt issued→completed), with
  fraud-flag down-weighting; add a `study_targeting_specs` JSON on studies; replace the (unused)
  `trustTier` read in task-listing with a simple `mean ≥ θ ∧ nEff ≥ 3` filter. **This is a real
  multi-dimensional score from existing data, no onboarding change yet.**
- **v1:** the calibration micro-task → real language/richness/numeracy priors; gold items in studies;
  explore/exploit/quota matcher; decay cron; operator Cells dashboard; buyer-facing targeting
  templates ("capability catalog").
- **v2:** buyer-feedback ingestion (close the loop on real quality), item-response calibration,
  longitudinal reliability, and a learned **respondent×study-type embedding + residual** so Senu can
  answer "yes, ~800 people fit" for India-specific study types never explicitly named — the cells AI
  labs will pay the premium for.

---

## Sources

- Prolific — improving data quality — https://www.prolific.com/resources/how-to-improve-your-data-quality
- Prolific — attention & comprehension check policy — https://researcher-help.prolific.com/en/articles/445153-prolific-s-attention-and-comprehension-check-policy
- PLOS One — data quality across MTurk/Prolific/CloudResearch/Qualtrics — https://journals.plos.org/plosone/article?id=10.1371%2Fjournal.pone.0279720
- Careless responding in crowdsourced samples (ScienceDirect) — https://www.sciencedirect.com/science/article/pii/S2590260120300096
- Warning statements reduce careless responding (PMC) — https://www.ncbi.nlm.nih.gov/pmc/articles/PMC11335820/
- Digital Personal Data Protection Act 2023 — https://en.wikipedia.org/wiki/Digital_Personal_Data_Protection_Act,_2023
- MeitY data-protection framework — https://www.meity.gov.in/data-protection-framework

---

## Appendix — Current-state grounding (what exists today)

- **Onboarding** (`packages/core/src/onboarding.ts`, `apps/pwa/components/OnboardingFlow.tsx`):
  splash/lang → phone → WhatsApp OTP → college/demographics → UPI + consent. Phone/VPA stored as
  salted SHA-256 hashes; alert phone AES-256-GCM encrypted only on opt-in.
- **`participants`**: `phoneHash, upiVpaHash, college, collegeType {engineering|arts|other}, year,
  city, lang, trustTier (PRESENT BUT UNUSED), alertPhoneE164Enc, createdAt`.
- **`fraudKindEnum`**: `too_fast, attention_fail, device_dup, phone_dup, vpa_dup, velocity`
  (`fraud_flags` keyed by `attempt_id`).
- **`completions`**: `deviceFingerprint, token, payloadChecksum, durationS, attentionPass, arm,
  rawPayload, verifiedAt`; unique `(participant, study)`.
- **`verifyCompletion.ts`**: HMAC → token → expiry → duration floor (`too_fast`) → attention
  (`attention_fail`) → arm validity → dedup → device/phone/VPA uniqueness → checksum. Sole payment
  authority. `shouldAutoReleaseBonus = attentionPass && !borderline` (`borderline` always false today
  — TODO z-score on response-time).
- **`studies`**: `mode {data_collection|experiment}, taskUrl, pricePaise, bonusPaise, armField,
  armValues, minTimeS, targetCompletions, hmacSecretRef`.
- **`startTask.ts`**: eligibility = exists + not-completed + reuse-live-attempt + budget cap
  (`FOR UPDATE`). **No targeting, trust gating, or audience segmentation exists.**
- **`panelExport.ts`** (`panel.v1`): QI `{collegeType, region, ageBand}`, k=5 suppression, per-export
  HMAC pseudonym tokens; emits `attentionPass, durationS, tooFast, hasFraudFlag, fraudKinds`.
- **No respondent score / reputation / ranking exists.** `participants.trustTier` is the hook.
