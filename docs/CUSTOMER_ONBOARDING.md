# Customer onboarding runbook

How a Senu operator takes a **data customer** (a research / AI / product team — e.g.
Sidira) from "we want India-native behavioral data" to a **live, paying study** whose
clean panel data is delivered back.

Audience: the Senu operator. The customer's engineer follows
`docs/TASK_HOST_INTEGRATION.md`. This runbook is the operational wrapper around it.

> **Mental model:** a customer brings a *task* (a 5-minute behavioral game/survey on
> their own web origin). Onboarding = provision a **study** for that task, hand the
> customer the **integration contract + a per-study secret**, prove one signed
> completion end-to-end on staging, then open the study to real participants and
> deliver the panel export.

---

## 0. Prerequisites (gates — confirm before you start)

These are founder/legal-owned and block **go-live**, not the setup:

- [ ] **Data agreement signed** with the customer (scope of data, anonymization, IP,
      the final export schema). This fixes §4 below — don't deliver data without it.
- [ ] **DPDP / TDS** posture confirmed for this customer's use (legal).
- [ ] **Payout rails live** — RazorpayX KYC complete and funded (so base + bonus can
      actually settle). Until then a study can be *built and tested on the dev seam*
      but cannot pay real participants.
- [ ] Senu is **deployed** (`deploy/DEPLOY.md`): `api.senulabs.ai/complete` reachable,
      `app.senulabs.ai` PWA live, operator console up, ledger account IDs configured.

If a gate is open, you can still do **§1–§3 on staging** with the dev seam; you just
can't flip §5 (go-live with real money).

---

## 1. Scope the study with the customer

Agree and write down, per study:

| Decision | Question to settle | Feeds |
|---|---|---|
| **Task URL** | The exact origin/path of the task (e.g. `https://decisionlab.click/split-the-loot`). | launch URL |
| **Randomization** | Does the **task** assign the A/B condition (Mode A) or does **Senu** (Mode B)? | `arm` handling (`TASK_HOST_INTEGRATION.md` §4) |
| **Arm vocabulary** | If Mode A: the exact `arm` values the task will report and what each means. | analysis |
| **Quality floor** | `minTimeS` — minimum engaged seconds below which a completion is rejected. | `verifyCompletion` |
| **Economics** | Base reward (₹), effort bonus (₹), and the price the customer pays per completion. | study funding, §9 margins |
| **Sample** | `target_completions` (the budget cap) and any demographic targeting (college tier, region, age band). | budget reservation, k-anon export |
| **Embedding** | Will the task host **allowlist Senu's origin** for an in-app iframe, or run **redirect/new-tab**? | launch tier (§3) |

> Keep the base reward **ethical and competitive** — this is participant trust, and it
> sets the price floor. Marigold (the bonus) is a top-up, never the whole pay.

---

## 2. Provision the study (operator console)

In the operator console, create the study with the §1 values:

- task URL, `minTimeS`, base reward (paise), bonus reward (paise), `target_completions`.
- This **generates a per-study `hmacSecret`** (the shared signing secret) and the
  study id. The secret is the trust root for §3 — handle it like a credential.
- **Fund the study** so the ledger has cost backing for the completions you expect
  (base + bonus + Senu margin). An unfunded study can issue attempts but should not be
  opened to real participants.

Record (in your secure store, not in chat/email plaintext):

```
study_id        = study_...
hmacSecret      = <generated — share over a secure channel only>
complete_url    = https://api.senulabs.ai/complete
launch_param    = participant_id        (inbound to task)
completion_key  = token                 (outbound from task = the participant_id)
signature_header = x-senu-signature
```

---

## 3. Hand the customer the integration contract

Send the customer's engineer:

1. **`docs/TASK_HOST_INTEGRATION.md`** — the full spec.
2. **`study_id`**, the **`hmacSecret`** (secure channel), and `complete_url`.
3. The **arm vocabulary** you agreed (Mode A) or that Senu will pass `arm` (Mode B).
4. Pointers to the `@senu/core` reference helpers (`signPayload`, `checksumPayload`,
   `canonicalize`) so a JS task is a copy-paste, and a non-JS task can replicate the
   canonical form exactly.

Tell them the two build tasks plainly:
- **On launch:** read `participant_id` from the URL, keep it.
- **On finish:** their **backend** posts the signed §3 body to `complete_url`.

---

## 4. Prove one completion end-to-end (staging)

Do **not** open to real participants until a real signed completion lands.

**Option A — the customer's task backend is ready (preferred):**
1. On staging, start an attempt for a test participant; capture the launch URL.
2. Have the customer's backend post a real signed completion for that token.
3. Confirm in the console: completion recorded, base released, bonus auto-released
   (clean + attention pass), and the payout state machine advanced (dev seam settles;
   RazorpayX settles once live).

**Option B — the task backend isn't ready yet (smoke the Senu side):**
- Use the **dev-only completion simulator** to prove Senu's half of the loop without a
  partner backend: it builds + HMAC-signs a completion for a live attempt and runs the
  **real** `verifyCompletion`, recording a `created` (never `paid`) completion.
  - Local (no DB): `pnpm --filter @senu/pwa exec next dev -p 3000`, onboard, start the
    task, click **"▸ Simulate task completion (dev)"**.
  - This is **dev/no-DB only** — the route 404s under `NODE_ENV=production` or whenever
    a `DATABASE_URL` is set, so it can never stand in for the real authority on a
    deployed environment. It validates wiring, not the partner's signing.

**Embedding check (iframe tier only):** load the task in Senu's runner on staging. If
it "refuses to connect," the task host has not allowlisted Senu — either get them to
add `frame-ancestors 'self' https://app.senulabs.ai`, or switch this study to the
**redirect tier**. (See `TASK_HOST_INTEGRATION.md` §5.)

Sign-off checklist:
- [ ] A real signed completion verified and paid (or dev-seam settled).
- [ ] `arm` values arrive and map to the agreed vocabulary.
- [ ] A **bad** signature / replay is rejected (ask them to send one — it must 4xx).
- [ ] `duration_s < minTimeS` is rejected.
- [ ] Task renders in the chosen tier (iframe allowlisted, or redirect works).

---

## 5. Go-live

- [ ] Study **funded** for `target_completions`; RazorpayX live and funded.
- [ ] Publish the study so it appears in eligible participants' task lists.
- [ ] Watch the first cohort in the console: completion rate, attention-pass rate,
      payout state machine (no stuck `processing`), fraud flags.
- [ ] The **budget cap** stops new starts at `target_completions` automatically (slot
      reservation) — confirm it trips and the study reads "full."

> **Manual deploy reminder:** if onboarding shipped backend changes (new routes,
> migration), Senu's API does not auto-deploy — redeploy per `deploy/DEPLOY.md` before
> go-live, or the new study 404s in prod.

---

## 6. Monitor & support (study running)

- **Completions / quality:** attention-pass and median `duration_s` per arm; investigate
  a low-quality arm before it burns budget.
- **Payouts:** the reconciler advances `created→processing→paid`; operator handles
  `failed`/`reversed`. Effort bonuses auto-release on clean completions; use
  **Approve bonus** / **Re-flag** for the manual-review path.
- **Fraud:** device/phone/VPA-dup and fingerprint signals; held bonuses stay
  ink/amber (never payout-green) until settled.
- **Participant trust:** payouts must actually arrive — a stuck payout is the fastest
  way to lose the panel.

---

## 7. Deliver the data

When `target_completions` is met (or the customer calls it):

- Export the **anonymized panel** from the operator console / API:
  ```
  GET /api/operator/export?study=<study_id>&format=csv|json&coarsen=date|week&k=<N>
  ```
  - **k-anonymity** small-cell suppression is enforced with a **hard floor of k=5**
    (you can only raise k, never disable it); rare quasi-identifier cells are
    suppressed.
  - Pseudonymous, per-run-salted ids — **no raw `attempt_id` / `participant_id` / phone
    / VPA** ever leaves Senu. The manifest deliberately emits **no suppression
    statistic** (so a recipient can't triangulate suppressed cells).
- Deliver per the **data agreement's** schema/format. Do not deliver data that the
  agreement (§0) doesn't cover.
- The customer's `arm` declarations are how they read the experiment; ship the arm
  vocabulary alongside the export.

---

## 8. Offboarding / next study

- Close or unpublish the study; the export remains reproducible from the recorded data.
- **Rotate the `hmacSecret`** if the customer relationship ends or the secret may be
  exposed (a new study gets a fresh secret regardless).
- Honor any **consent withdrawals** that arrived during the study (encrypted alert
  phone NULLed, pending notifications cancelled) before final delivery.

---

## Quick reference

| Thing | Value / location |
|---|---|
| Completion endpoint | `POST https://api.senulabs.ai/complete` |
| Signature header | `x-senu-signature` (hex HMAC-SHA256) |
| Signing input | `canonicalize(body)` with the study's `hmacSecret` |
| Launch param (in) | `participant_id` = the attempt token |
| Completion key (out) | `token` = the same attempt token |
| Reference helpers | `@senu/core`: `signPayload`, `checksumPayload`, `canonicalize`, `verifySignature` |
| Partner spec | `docs/TASK_HOST_INTEGRATION.md` |
| Deploy / redeploy | `deploy/DEPLOY.md` |
| Local loop without a task backend | dev simulator: `apps/pwa/app/api/dev/complete` + "Simulate task completion" button (dev/no-DB only) |
