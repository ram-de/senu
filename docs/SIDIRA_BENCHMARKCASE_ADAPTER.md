# Sidira BenchmarkCase Adapter — `senu.export.v1` → BenchmarkCase

> **Status:** draft contract (no code yet). The downstream adapter referenced by
> `docs/EXPORT_ENVELOPE.md` Appendix A.
> **Direction:** Senu → Sidira. Authored **once**; one adapter, not per study.
> **Gated by:** the written Sidira–Senu data agreement (ARCHITECTURE.md A7).

## 1. What this is (read first)

Senu exports anonymized **per-person** rows (`senu.export.v1`). Sidira scores its
simulator against **per-experiment** cases (`BenchmarkCase`). This adapter is the
**translator** between the two shapes. It is a *downstream* artifact — not part
of the Senu envelope — so the envelope stays customer-agnostic and this mapping
is the only Sidira-specific piece.

It mirrors an adapter Sidira already ships: `UpworthyAdaptationResult`
(Upworthy A/B headline tests → `BenchmarkCase[]` + skipped). The Senu adapter
is the same pattern with a different source.

```
senu.export.v1 rows  ──(this adapter)──►  { cases: BenchmarkCase[], skipped: SenuSkip[] }
   one row per person                         one case per (study, metric)
```

## 2. The two shapes

**Senu side** — `senu.export.v1` (see `EXPORT_ENVELOPE.md`): one row per
completion, carrying `subject`, `study.arm`, `demographics`, `quality`, and the
schema-validated `behavior.values`.

**Sidira side** — `BenchmarkCase` (from `backend/sidira_simulator/schemas/
benchmark.py`), three parts:

| Part | What it is |
|------|-----------|
| `capability` | The product/feature being tested, in Sidira's production input shape: `name`, `surfaces[]`, `roles[]`, `entry_points[]`, `reverse_prd` (prose), `reverse_figma` (UI). |
| `hypothesis` | The change under test: `capability_name`, `prose` (control→treatment diff), optional `proposed_prd` / `proposed_figma`, and a **metric elicitation** (`metric_name` + action/moment labels). |
| `ground_truth` | The measured outcome: `metric_name`, `control_metric`, `treatment_metric`, `observed_lift` (signed, `treatment − control`, native units), `winner` ∈ {control, treatment, tie}. |

Sidira then runs its **exact production call** `render_state_diff(capability,
hypothesis)`, simulates both arms, predicts a lift, and scores **predicted lift
vs `observed_lift`**. That predicted-vs-actual pair is what the conversion
calibrator (#222) consumes.

## 3. The easy half — `ground_truth` (pure aggregation)

Senu's envelope already carries everything `ground_truth` needs. The adapter:

1. Take the study's envelope rows, **drop ineligible rows** (`quality.tooFast`,
   failed `attentionPass`, any `hasFraudFlag`).
2. Pick the **scored metric** for this task type (declared per behavior schema —
   §6) and compute it **per arm** (e.g. `accept_rate = mean(behavior.values.accepted)`).
3. Assign `control` / `treatment` (§5) and fill:
   `control_metric`, `treatment_metric`, `observed_lift = treatment − control`,
   `winner` (sign of the lift; `tie` within an epsilon).

This half is mechanical and fully specified by the envelope. No new metadata.

## 4. The hard half — `capability` + `hypothesis` (needs new metadata)

The envelope says `arm: "A"` / `"B"` — but **not what A and B mean**. To build a
`capability` + `hypothesis`, the adapter needs a per-study description of the
task and the A→B change. Senu does not store this today. This is the contract's
real open work (§7).

Two deeper tensions to settle, not just fill in:

- **Paradigm fit.** Sidira's `capability`/`hypothesis` model a **product/feature
  change** (`reverse_prd`, `reverse_figma`, `proposed_figma`). A behavioral-econ
  game (Split the Loot) is a **decision task**, not a product screen. Expressing
  it as a "product" + "feature diff" is a modeling choice, not a given. The spec
  must decide: do we describe each Senu task *as a product surface* (a task
  screen with a PRD/Figma), or do we extend Sidira to accept a non-product
  "decision task" capability? (Recommended: start by describing the task as a
  single-surface product so we reuse the production path unchanged.)
- **Metric routing.** Sidira's metric registry is a **closed set**:
  `metric_name ∈ {conversion, retention, ctr, visit}` (a deliberately closed
  Literal — an unknown metric fails loudly, no silent degradation). A Senu
  metric like `accept_rate` is **not** in it. So each behavior-schema metric must
  either (a) **map onto** a registered metric (e.g. an accept/decline decision ≈
  `conversion`), or (b) trigger a **new metric registration** in Sidira (#275
  registry), or (c) be scored on **sentiment/direction only** (no paired-metric
  lift). This choice is per task type and belongs in the spec.

## 5. Control vs treatment

Senu studies carry arm labels (`A`/`B`), not a baseline designation. The adapter
needs to know which arm is the **control**. Source of truth options (decide one):
the study's `armValues` order (first = control), or an explicit per-study
`controlArm` field. A data-collection study (no arm) yields **no case** — it is a
panel, not an experiment (→ skipped, §8).

## 6. Per-task metric declaration

Each behavior schema (§7 of `EXPORT_ENVELOPE.md`) declares its **scored metric**:
which `behavior.values` field is the outcome, how it aggregates (mean / rate /
…), and which Sidira `metric_name` it routes to. Example for `split_the_loot.v1`:

```
scoredMetric:
  field: "accepted"          # from behavior.values
  aggregate: "rate"          # mean of a boolean → an acceptance rate
  sidiraMetric: "conversion" # routes through the registered conversion metric
  groundTruthName: "accept_rate"
```

This is the only place a task's metric is defined — same single-source-of-truth
discipline as the codebook.

> **Two `metric_name` fields, do not conflate them.** `hypothesis.metric_name`
> is the **closed routing literal** (`conversion | retention | ctr | visit`) that
> drives Sidira's elicitation — fill it from `sidiraMetric`. `ground_truth.
> metric_name` is a **free-form label** for the measured outcome (Sidira types it
> as a plain string, default `"ctr"`) — fill it from `groundTruthName` (e.g.
> `"accept_rate"`). The routed metric and the measured-outcome label are
> deliberately different values.

## 7. The arm dictionary (the open contract item)

To synthesize `capability` + `hypothesis`, Senu (or the data agreement) must
supply, **per study**, a small description block. Proposed fields — to confirm
with the Sidira side:

```jsonc
{
  "capability": {
    "name": "Split the Loot",
    "surfaces": ["task"],
    "reverse_prd": "A two-player split: the participant proposes how to divide …",
    "reverse_figma": { /* the task screen, in Sidira's ReverseFigma shape */ }
  },
  "arms": {
    "A": { "label": "control",   "prose": "Neutral framing: 'divide the payment'." },
    "B": { "label": "treatment", "prose": "Loot framing: 'split the loot'." }
  },
  "hypothesis": {
    "prose": "Treasure framing makes proposers offer more generous splits.",
    "metric_name": "conversion",
    "conversion_action": "accept the split",
    "conversion_action_label": "Accept"
  }
}
```

**This block is the whole open question.** It is not a coding problem — it is the
"what exactly are we measuring, and how is the change described to the simulator"
agreement. Until it exists, the adapter can produce `ground_truth` but not a
renderable case.

## 8. Skip rules (never silently drop)

A study that **can't** form a valid case is recorded as a skip with a reason,
never omitted from the denominator — the same honesty discipline as Sidira's
`SkippedPair`. But Sidira's `SkippedPair` is keyed by `control_index` /
`treatment_index` because its source (Upworthy) is an already-**paired**
dataset. This adapter aggregates rows into **one case per (study, metric)**, so
there is no pair index to populate. The contract therefore defines its own
**study-keyed** skip record:

```jsonc
SenuSkip {
  "studyId": "study_7f3a",
  "behaviorSchema": "split_the_loot.v1",
  "metric": "accept_rate",   // omitted when the skip is pre-metric (no_scored_metric)
  "reason": "no_arm_dictionary"
}
```

Skip reasons:

- `no_arm` — data-collection study (a panel, not an experiment).
- `single_arm_after_suppression` — k-anonymity suppressed one arm's cell.
- `no_scored_metric` — the behavior schema declares no scored metric.
- `no_arm_dictionary` — §7 metadata missing for this study.
- `metric_unroutable` — the scored metric maps to no registered Sidira metric.

The adapter returns `{ cases: BenchmarkCase[], skipped: SenuSkip[] }`.

## 9. Identity, provenance, versioning

- `case_id`: `senu:<studyId>:<behaviorSchema>:<groundTruthName>` (stable, unique).
- `source`: `"senu.export.v1"` (the envelope version it was built from).
- A case records the **behavior schema version** so a re-run is reproducible and
  a schema bump produces a distinct case lineage.

## 10. Worked example — Split the Loot

**Input** — a `senu.export.v1` export, after dropping failed-quality rows:

| arm | n | accepted (count) |
|-----|---|------------------|
| A (control)   | 60 | 42 |
| B (treatment) | 58 | 48 |

**Adapter output** — one `BenchmarkCase`:

```json
{
  "case_id": "senu:study_7f3a:split_the_loot.v1:accept_rate",
  "source": "senu.export.v1",
  "capability": { "name": "Split the Loot", "surfaces": ["task"],
                  "reverse_prd": "…", "reverse_figma": { "…": "…" } },
  "hypothesis": { "capability_name": "Split the Loot",
                  "prose": "Treasure framing makes proposers offer more generous splits.",
                  "metric_name": "conversion",
                  "conversion_action": "accept the split",
                  "conversion_action_label": "Accept" },
  "ground_truth": {
    "metric_name": "accept_rate",
    "control_metric": 0.70,
    "treatment_metric": 0.83,
    "observed_lift": 0.13,
    "winner": "treatment"
  }
}
```

> Note the deliberate split (§6): `hypothesis.metric_name` is the **routed**
> literal `"conversion"`; `ground_truth.metric_name` is the **measured-outcome
> label** `"accept_rate"`. Same word, two fields, two values.

Sidira runs `render_state_diff(capability, hypothesis)`, simulates arms A and B,
predicts a lift, and scores it against `observed_lift = +0.13` — **did the sim
pick the right winner, and how close on size.** Given Sidira's directional-only
benchmark posture, the headline score is the **sign/winner**, with magnitude as a
secondary read.

## 11. Open decisions for sign-off

1. **Paradigm** — describe each Senu task as a single-surface "product", or
   extend Sidira to a non-product "decision task" capability? (§4)
2. **Metric routing** — for each task type, map its scored metric onto a
   registered Sidira metric, or register a new one? (§4, §6)
3. **Arm-dictionary owner + storage** — does Senu store the §7 block (a new
   `studies` field / per-task config), or does the data agreement provide it
   out-of-band? (§7)
4. **Control designation** — `armValues` order vs an explicit `controlArm`? (§5)
