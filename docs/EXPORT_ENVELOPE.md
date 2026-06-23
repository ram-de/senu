# Senu Export Envelope — `senu.export.v1`

> **Status:** v1 draft (foundation shipped; console wiring tracked separately).
> **Owner:** Senu platform. **First consumer:** Sidira (in-house).
> **Privacy authority:** ARCHITECTURE.md **A7** + the DPDP consent record + the
> written Sidira–Senu data agreement.

## 1. Why this exists (read first)

Senu's job in Phase 1 is to feed Sidira clean, real-human behavioral data. The
**Export Envelope** is the single, **versioned, customer-agnostic** contract for
that hand-off. It is drafted **once** and reused across every study, task type,
and (later) customer — we never negotiate a bespoke schema per customer.

The variability that *does* exist is **per task type**, not per customer, and it
lives in exactly one place: the `behavior` block. Everything else (subject,
demographics, quality, privacy guarantees) is identical for all data Senu ships.

### The three-layer model

| Layer | Defined how often | Owner |
|-------|-------------------|-------|
| **Envelope** (subject, demographics, quality, privacy, meta) | **Once**, versioned `senu.export.v1` | Senu platform |
| **Behavior schema** (the per-task payload field set) | **Once per task type**, versioned `<task>.v<n>` | Task author, registered in `@senu/core` |
| **Per-customer contract** | **Nothing** — consumers read the standard envelope; at most a thin downstream adapter | — |

> If you ever find yourself writing a *new envelope* for a customer, stop: the
> design has failed. Customers consume `senu.export.v1`; Sidira's BenchmarkCase
> mapping (Appendix A) is one downstream adapter, authored once.

## 2. The core decision: `behavior` is a schema-validated artifact, never raw

The current panel export (`buildPanelExport`) **deliberately omits**
`completions.rawPayload` — A7 data minimization. v1 reintroduces behavioral
signal **without** abandoning that posture, by the following rule:

> **`behavior.values` carries only fields a task type has DECLARED in a
> registered behavior schema, validated and typed on export. Undeclared payload
> keys are dropped. Free text is excluded by default.**

This is **not** a `rawPayload` pass-through. Rejected alternatives:

- **Raw pass-through** — reintroduces the exact PII/free-text risk A7 was built
  to prevent; would require a separate per-task DPDP review and trust that no
  task ever emits identifying free text. Not in `senu.export.v1`.
- **Envelope-only (defer behavior to v2)** — ships nothing of value to Sidira,
  who needs the behavioral signal now.

## 3. Versioning

Two **independent** version axes so a task's payload can evolve without rev'ing
the whole envelope:

- **Envelope version** — `senu.export.v1` (constant `SENU_EXPORT_ENVELOPE_VERSION`).
  Bumped only when the envelope *structure* changes (new top-level block, changed
  privacy guarantee).
- **Behavior schema version** — `<task_type>.v<n>` (e.g. `split_the_loot.v1`),
  carried per row in `behavior.schema`. Bumped when a task's declared field set
  changes. Old exports remain readable: the schema id tells the consumer exactly
  which field set to expect.

Consumers MUST switch on `behavior.schema`, never assume a field set.

## 4. The envelope shape

A single export is one JSON document: a `meta` block + a `rows` array. One row
per surviving completion (post k-anonymity suppression).

```json
{
  "envelope": "senu.export.v1",
  "meta": {
    "studyId": "study_uuid",
    "generatedAt": "2026-06-23",
    "k": 5,
    "timeCoarsening": "date",
    "emittedRows": 123,
    "privacy": {
      "pseudonym": "per_export_hmac_sha256",
      "smallCellSuppression": "demographic_qi",
      "quasiIdentifiers": ["collegeType", "region", "ageBand"],
      "rawPayloadReleased": false,
      "freeTextPolicy": "exclude_raw"
    }
  },
  "rows": [
    {
      "subject": {
        "token": "per_export_participant_hmac",
        "attemptRef": "per_export_attempt_hmac"
      },
      "study": { "studyId": "study_uuid", "arm": "treatment_a" },
      "demographics": {
        "collegeType": "government",
        "region": "chennai",
        "ageBand": "unknown"
      },
      "quality": {
        "attentionPass": true,
        "durationS": 214,
        "tooFast": false,
        "hasFraudFlag": false,
        "fraudKinds": [],
        "completedAt": "2026-06-23"
      },
      "behavior": {
        "schema": "split_the_loot.v1",
        "values": {
          "offerAmount": 40,
          "accepted": true,
          "roundCount": 3,
          "choiceSequence": ["fair", "selfish", "fair"],
          "reactionTimeBucketMs": "1000-1500"
        },
        "redactions": [
          { "field": "openExplanation", "reason": "free_text_excluded" }
        ]
      }
    }
  ]
}
```

### Field reference

- **`subject.token`** — pseudonymous, non-reversible, per-export participant join
  key (`deriveExportToken`). Same participant's rows share it *within an export*;
  non-joinable across exports (fresh salt per run).
- **`subject.attemptRef`** — pseudonymized per-completion row key
  (`deriveAttemptRef`). Never the raw attempt id.
- **`study.arm`** — experimental arm (`unknown` for data-collection studies).
- **`demographics`** — the **only** k-anonymity quasi-identifiers. Bucketed:
  `collegeType`, `region`, `ageBand` (raw age never emitted).
- **`quality`** — effort/fraud signals for Sidira to filter on. `completedAt` is
  coarsened (date or ISO-week), never a timestamp.
- **`behavior.schema`** — the registered task schema id (`<task>.v<n>`).
- **`behavior.values`** — declared, validated fields only.
- **`behavior.redactions`** — `{field, reason}` for declared fields withheld
  (e.g. free text). Gives the consumer observability without leaking contents.

## 5. Privacy model (A7) — what makes `behavior` safe

1. **Behavior is NOT a quasi-identifier.** k-anonymity small-cell suppression is
   computed on `{collegeType, region, ageBand}` ONLY. Behavioral fields are
   high-cardinality; treating them as QIs would shatter every cell. They are the
   *sensitive attribute* a k-anon row protects, never part of the QI key. The
   suppression that already runs in `buildPanelExport` is reused verbatim — the
   envelope attaches behavior to rows that **already survived** suppression.
2. **Allowlist, not denylist.** Only declared fields are emitted. An
   undeclared/new payload key is dropped — a task can't accidentally leak a field
   by adding it to its payload.
3. **No raw payload, no row-level timestamps, no raw ids** — unchanged from A7.
4. **Free text** (§6).

## 6. Free-text policy

**Default: raw free text is excluded from `senu.export.v1`** and recorded in
`redactions`. A behavior schema MAY instead emit *safe derived* signals from a
free-text field:

- `present: true|false`, `charCountBucket`, `wordCountBucket`
- a `language` code, if derived safely
- controlled labels from a **fixed allowlist** classifier (documented in the
  schema)

**Never** a plain hash of the text — free text is low-entropy and dictionary-
attackable. (A keyed per-export HMAC is permitted ONLY for duplicate detection
*within one export*, never as a stable cross-export key.) Raw free-text release
requires a separate version, legal review, and its own consent/data agreement —
it is out of scope for `senu.export.v1`.

> **No arbitrary strings.** There is no field type that emits a free-form
> string. `type: "string"` **requires** an `allow` list (a fixed vocabulary); a
> value outside it is dropped. So a free-text field can never leak verbatim by
> being mislabeled — participant prose must be declared `freeText` (excluded) or
> reduced to a safe derived signal above.

## 7. Behavior schema registry + codebook

Each task type declares a `BehaviorExportSchema` registered in `@senu/core`
(code registry for Phase 1; may move to the DB later — but always keyed by **task
type**, never by customer). A schema is a list of `BehaviorFieldSpec`:

```ts
{
  id: "split_the_loot.v1",
  fields: [
    { name: "offerAmount",   source: "offer_amount",   type: "number" },
    { name: "accepted",      source: "accepted",       type: "boolean" },
    { name: "roundCount",    source: "rounds.length",  type: "number" },
    { name: "choiceSequence",source: "choices",        type: "enumArray",
      allow: ["fair", "selfish"] },
    { name: "reactionTimeBucketMs", source: "rt_ms",   type: "numberBucket",
      buckets: [500, 1000, 1500, 2000] },
    { name: "openExplanation", source: "explanation",  type: "freeText" }, // excluded by default
  ],
}
```

The registered schema **is** the codebook: field names, types, units, and
allowed values are all declared in one place, machine-checked on export, and
shipped as the `behavior.schema` id so the consumer can resolve it.

## 8. Compatibility & evolution rules

- Add a field → **new behavior schema version** (`split_the_loot.v2`). Never
  silently change `.v1`'s field set.
- Change the envelope structure → **new envelope version** (`senu.export.v2`).
- The CSV panel export (`panel.v1`, demographics+quality only) is unchanged and
  remains available; the envelope is the **JSON** hand-off that adds `behavior`.

---

## Appendix A — Sidira ingest mapping (authored once)

Sidira is the first consumer. Its ingest adapter maps `senu.export.v1` →
Sidira's BenchmarkCase format. This is **one downstream adapter**, not part of
the Senu envelope, and it is gated behind the written Sidira–Senu data agreement
(A7). Sketch (to finalize with the Sidira side):

| Senu envelope | Sidira BenchmarkCase |
|---------------|----------------------|
| `subject.token` | subject grouping key |
| `study.arm` | condition / arm |
| `demographics.*` | cohort bucket |
| `behavior.values.*` | observed outcome features (per `behavior.schema`) |
| `quality.*` | inclusion filter (drop `tooFast` / failed attention) |

> Open item before a real run: agree the BenchmarkCase target schema + which
> `behavior` fields are the predicted-vs-actual outcomes Sidira calibrates on.

The full draft of this adapter — grounded in Sidira's actual `BenchmarkCase`
(`capability` / `hypothesis` / `ground_truth`), with the per-arm "arm
dictionary" metadata, the metric-routing constraint, skip rules, and the open
sign-off decisions — lives in **`docs/SIDIRA_BENCHMARKCASE_ADAPTER.md`**.
