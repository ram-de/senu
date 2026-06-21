# Senu — Market Need & Viability Research

> Method: multi-source web research with 3-vote adversarial verification (a claim
> needs 2/3 to survive). 6 angles, 28 sources fetched, 114 claims extracted, 25
> verified → 22 confirmed, 3 killed. Run 2026-06-21. Confidence noted per finding.
> Predominantly primary sources (peer-reviewed journals, company docs, OpenAI).

## Verdict

**Is the need REAL?**
- **YES on the science/demand side** — the WEIRD-sample gap is one of the
  best-documented facts in behavioral science and has *not* improved through 2025.
- **YES on the Prolific-gap side** — thin India coverage and no UPI are confirmed
  by primary sources.
- **PARTIAL on the AI-buyer side** — willingness-to-pay exists, but labs often
  **build in-house** (OpenAI built IndQA themselves), and the cleanest
  "cultural-alignment data" product has a measurement-validity problem.

**Strongest wedge:** India-native behavioral-**sample recruitment** — UPI payouts +
regional/demographic targeting at a fraction of Prolific's cost — sold first to
**academic + product/UX researchers** who currently cannot get representative
Indian samples on incumbent platforms. AI-eval/cultural data is an **upside
channel, not the foundation**. Note: **Besample is the competitor to beat** on this
exact wedge.

**3 riskiest assumptions (all under-verified — must be tested before building):**
1. **Supply/pay quality** — that ₹30–50 (~$7.20/hr) recruits *thoughtful,
   low-fraud* 5-min participation. This sits **below Prolific's $8/hr absolute
   floor** and the surviving evidence does not verify Indian microtask wages or
   fraud failure modes. Quality-at-that-price is unproven.
2. **Build-vs-buy** — that AI labs will *buy* India behavioral/eval data from a
   marketplace rather than build in-house (IndQA) or use incumbents (Karya). The
   marketplace-intermediary demand is the least-proven link.
3. **Margin × regulation** — that the ~₹150 (~$1.80) charge and 67–80% margin
   survive both competitive pressure and India's DPDP Act 2023 / TDS costs
   (neither verified here).

---

## Findings by question

### Q1 — DEMAND: is non-Western behavioral data really wanted? ✅ HIGH confidence
- ~**96%** of psychology samples historically from Western industrialized
  countries (**12%** of world population); **68% from the US alone**. A US
  undergraduate is **>4,000×** more likely to be a research subject than a
  non-Westerner. *(Henrich et al. 2010)*
- **It has not improved.** 1,293 samples in BPS journals 2021–2023 were **67.6%
  Western** (Asia 9.9%); *Psychological Science* Q1 2023 had only **9% non-Western**
  samples — flat vs. 10% in 2014 and 2017. APA journals 2014–2018 represented only
  11% of world population.
- The need is **substantive, not just fairness**: WEIRD subjects are documented
  "frequent outliers… among the least representative populations one could find
  for generalizing about humans" across fairness, cooperation, moral & spatial
  reasoning, self-concept.
- Sources: Henrich WEIRD paper (UBC); Nature Human Behaviour s44271-024-00179-1;
  PMC12852971; PMC12274141.

### Q2 — PROLIFIC GAP: is the incumbent weakness real? ✅ HIGH confidence
- Prolific's **own help page**: "Most participants live in OECD member countries"
  and lists **India among "countries with small participant populations."**
  Researchers report tiny achievable Indian Ns (e.g. n=60).
- **No UPI anywhere in the incumbent stack.** CloudResearch Connect pays only via
  PayPal ($5 min), US-only bank transfer, or Amazon gift cards; non-US users get
  **PayPal only**.
- **Pricing/ethics constraint:** Prolific fee = **33.3%** (academic) / **42.8%**
  (corporate) on top of rewards; recommended min pay **£9/$12/hr**, absolute floor
  **£6/$8/hr**. A 5-min task at recommended rate ≈ $1.33–1.43 to the researcher.
  → Senu's ~$1.80 charge at ~70% margin is *structurally similar* to incumbent
  markups, **but** Senu's ₹50/5-min payout ≈ **$7.20/hr — below Prolific's $8
  absolute floor**. This is the central ethical-pay tension.
- Sources: Prolific participants page; Prolific pricing page; CloudResearch Connect.

### Q3 — COMPETITORS: is the space empty? ❌ NO. ✅ HIGH confidence
- **Besample** — tagline *"Research beyond the West,"* raised **$1.1M (May 2025)**
  on the exact thesis ("90% of human data… comes from a handful of Western
  populations"), recruiting across **~42 non-WEIRD countries**, serving Harvard/
  Stanford + Accenture. **This is the closest direct competitor to Senu's wedge.**
  (A claim that Besample is a general global pool was *refuted* — it is
  specifically non-WEIRD.)
- **Karya** (Bengaluru, 2021) — **$800K+ paid to workers, 35M+ tasks, 24 states**;
  22 Indian languages + multimodal data; oriented to **AI-training language data**,
  nonprofit/social-enterprise. Validates India-data demand at scale but is
  **adjacent** (not 5-min behavioral experiments). Its named-lab client list is
  *reported, not primary-verified* (that specific claim was refuted).

### Q4 — AI-DATA BUYER: will labs pay? 🟡 PARTIAL. ✅ HIGH confidence on the nuance
- **Demonstrated demand:** OpenAI's **IndQA** (Nov 2025) calls existing non-Western
  benchmarks "saturated"/inadequate and built a new India benchmark — 2,278
  questions, 12 languages, 10 cultural domains, **261 paid Indian experts**.
- **But qualified:** IndQA was built with **in-house/partner-recruited** experts,
  not bought from a marketplace → proves demand for the *data type* more than for a
  *Senu-style intermediary* (the build-vs-buy risk).
- **Product-validity caveat:** measured "cultural alignment" of an LLM is largely a
  **methodological artifact** — "response variations from trivial format changes
  often exceed real-world cultural differences" (MIT, 2025). Selling
  alignment-data as a clean product is fragile.

### Q5 — SUPPLY ECONOMICS: ⚠️ NOT VERIFIED (evidence gap)
- No surviving claim established what microtask.in / TaskBucks / Indian panels
  actually pay students, nor the fraud/satisficing/bot failure modes at ₹30–50.
- **This is an open question, not a clean bill of health.** The ethical-pay flag
  from Q2 ($7.20/hr < $8 floor) makes it the #1 thing to validate empirically.

### Q6 — UNIT ECONOMICS: 🟡 PARTIALLY verified
- Prolific's comparable markups (33–43%) and pay floors are confirmed; the **~₹150
  charge and 67–80% margin themselves were NOT independently verified** against any
  India-market comparable, and not after payment-processing, fraud-screening, and
  compliance costs are deducted.

### Q7 — REGULATION (DPDP Act 2023 / TDS): ⚠️ NOT VERIFIED (evidence gap)
- No claim on DPDP consent/data-fiduciary/anonymization-for-resale or TDS
  withholding on UPI payouts survived verification. Treat as **unquantified risk**,
  not absence of obligation. (Secondary sources fetched: EY DPDP explainer;
  ClearTax §194R; dpdpa.com §4 — to be read directly in a follow-up.)

---

## Killed / refuted claims (excluded for honesty)
1. "Structural barriers make non-Western data scarce/hard to generate locally" —
   refuted 1-2 (so don't lean on a 'data is impossible to produce locally' story).
2. "Besample is a general worldwide Prolific-style pool" — refuted 0-3 (it is
   specifically non-WEIRD).
3. "Anthropic/OpenAI/Google/Microsoft are confirmed paying Karya customers for
   India data" — refuted 0-3 on the cited page (treat client list as reported).

## What to do with this
- The science/gap thesis is **validated** — lead with it.
- Close the three evidence gaps **before** committing the build: (a) a small live
  pricing/quality pilot on TN students to test ₹-level pay vs. effort/fraud; (b) a
  DPDP/TDS legal read; (c) 2–3 buyer-discovery calls to test buy-vs-build.
- Position **against Besample**, not (only) Prolific. Senu's differentiators vs.
  Besample = India-native depth (UPI, college verification, regional targeting) +
  AI Task Builder + game/behavioral tasks (vs. survey samples).

## Source list
See the verified-source table in the session notes; key primary sources: Henrich
WEIRD (UBC), Nature Hum. Behav. 2024, Prolific participants & pricing pages,
CloudResearch Connect, besample.app + GlobeNewswire raise, karya.in/impact,
openai.com/index/introducing-indqa, arXiv 2503.08688 (cultural-alignment validity).
