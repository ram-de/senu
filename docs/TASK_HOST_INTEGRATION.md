# Task-host integration contract

How a **customer's task** (e.g. "Split the Loot" on `decisionlab.click`) connects to
Senu so that a participant's play turns into a verified, paid completion.

This is the partner-facing spec. It is the source of truth for the two things a
customer's engineer must build, and for the trust boundary that keeps payouts honest.

> **One-line model:** Senu launches the task with a token, the participant plays on
> the task's own origin, and the task's **backend** posts a **signed** completion
> back to Senu. The browser is never trusted with money.

---

## 1. The trust boundary (read this first)

There are two channels between the task and Senu. They are **not** equal.

| Channel | Direction | Trust | What it's for |
|---|---|---|---|
| **Browser** (redirect / `postMessage`) | task → participant's browser → Senu | **UNTRUSTED** — a participant can forge it | UX only: bounce the user back, trigger a status poll |
| **Server-to-server (S2S) webhook** | task **backend** → Senu API | **TRUSTED** — HMAC-signed, participant can't forge | The **only** thing that writes a completion or pays |

This is architecture decision **A1**: *the S2S HMAC webhook is the only payout/data
authority.* A redirect with a "completion code" in the URL is convenient, but a
participant can just type that URL — so in Senu it is a *return signal*, never a
payment. Everything that touches money rides the signed channel.

---

## 2. Launch: what Senu sends the task

When a participant starts a study, Senu issues an **attempt** with a one-time
**token** and builds the launch URL (`packages/core/src/startTask.ts` →
`buildLaunchUrl`):

```
<taskUrl>?participant_id=<TOKEN>&redirect=<https://api.senulabs.ai/complete?token=<TOKEN>>
```

| Param | Meaning | The task must… |
|---|---|---|
| `participant_id` | The Senu **attempt token**. This is the join key for everything. | **Capture and keep it** for the whole session, and **echo it back** as `token` in the completion. (In Qualtrics this is "embedded data"; for a custom game, read it from the query string at load.) |
| `redirect` | Where to bounce the browser when the task is done. | **Optional convenience.** Send the participant here at the end so Senu re-polls and shows their earnings. Carries no authority. |

> **Yes — you agree on the variable name.** `participant_id` (inbound) and `token`
> (outbound) are the contract. If you rename them, the integration breaks.

---

## 3. Completion: what the task's backend sends Senu

When the participant finishes, the **task's backend** (not the browser) POSTs to the
console's completion route (`apps/console/app/api/complete/route.ts`):

```
POST https://api.senulabs.ai/complete       ← public host is a deploy-time mapping
Content-Type: application/json                  to the console's /api/complete route
x-senu-signature: <hex HMAC>                    (ARCHITECTURE A1). Confirm the exact
                                                public URL per the live deploy.
```

### 3.1 Body

(`packages/core/src/verifyCompletion.ts` → `completionBodySchema`)

| Field | Type | Required | Notes |
|---|---|---|---|
| `token` | string | **yes** | The `participant_id` from launch. **Source of truth** — Senu looks the attempt up by this. |
| `attempt_id` | string | yes | Informational; the task's own id for the attempt. |
| `arm` | string \| null | optional | **The condition the participant got**, if the *task* did the randomization (Mode A). See §4. |
| `attention` | boolean | **yes** | Did they pass the task's attention/quality check? |
| `duration_s` | integer ≥ 0 | **yes** | Seconds engaged. Must be ≥ the study's `minTimeS` or Senu rejects it. |
| `payload` | any JSON | **yes** | The task's raw result data (choices, scores, timings…). |
| `payload_checksum` | string | **yes** | `SHA-256` of the canonical `payload` (see §3.3). Must match. |
| `nonce` | string | **yes** | Unique per completion. Replay protection. |
| `device_fingerprint` | string \| null | optional | Fraud signal gathered at the runner. |

### 3.2 Signature

```
x-senu-signature = HMAC_SHA256( study.hmacSecret, canonicalize(body) )   // hex
```

- **`study.hmacSecret`** is a per-study shared secret Senu gives you at onboarding.
  Treat it like a password; it never appears in a URL or the browser.
- **`canonicalize`** = deterministic JSON: object keys recursively **sorted**, no
  extra whitespace (`packages/core/src/crypto.ts` → `canonicalize`). Senu re-parses
  your raw body and recomputes the canonical form before comparing, so you must
  sign the *same* canonical bytes.
- Reference implementations are exported from `@senu/core`: `signPayload(secret, body)`,
  `checksumPayload(payload)` (for `payload_checksum`), and `verifySignature`. If you
  build in another language, replicate `canonicalize` exactly (sorted keys, compact).

### 3.3 `payload_checksum`

```
payload_checksum = SHA-256( canonicalize(payload) )   // hex, via checksumPayload()
```

It binds the signed envelope to the exact result data, so neither can be swapped.

### 3.4 What Senu does on receipt

`verifyCompletion` runs **every** gate before a rupee moves: valid signature →
known/live/unexpired attempt for that `token` → not already completed (idempotent) →
`duration_s ≥ minTimeS` → `payload_checksum` matches → fraud checks. Only then does it
write the completion and release the base payout (and auto-release the effort bonus on
a clean, quality-passing completion). A bad signature or a replay is rejected with no
side effects.

---

## 4. Where randomization happens (`arm`)

A/B condition assignment is a **per-study choice**:

- **Mode A — the task randomizes.** The task assigns the participant to a condition
  and **declares it back** in `arm`. Senu must be told, at onboarding, **what values
  you will send and what they mean** (e.g. your `"B"` = "saw the new layout"). This is
  the demo "Split the Loot" model. Senu issues the attempt with `arm = null` and learns
  it at completion.
- **Mode B — Senu randomizes.** Senu picks the arm and passes it in on launch; the
  task just echoes it back. Use when the condition must be balanced or pre-registered
  on Senu's side.

Either way: agree the arm vocabulary up front. An unrecognized `arm` is still recorded
but can't be interpreted in analysis.

---

## 5. Showing the task inside Senu (the iframe question)

Senu's runner wraps the task in a thin Senu-branded overlay. **Whether the task can be
*embedded* is controlled entirely by the task's own response headers**, not by Senu.

A task that sends `Content-Security-Policy: frame-ancestors 'none'` (or
`X-Frame-Options: DENY/SAMEORIGIN`) **cannot be put in Senu's iframe** — the browser
refuses, even though the URL loads fine in its own tab. There is no header Senu can set
to override this; the embedded site is always in control of who may frame it.

Three launch tiers (architecture decision **#12**):

| Tier | When | Embedding | Trust |
|---|---|---|---|
| **First-party iframe** (Phase 1) | The task host **allowlists Senu's origin** | `frame-ancestors 'self' https://app.senulabs.ai` on the task host | S2S webhook (§3) |
| **Redirect / new-tab** | Any host you don't control, or that won't allowlist | None — the task runs on its own origin in a new tab/Custom Tab; Senu never frames it | S2S webhook (§3) |
| **Native WebView** (later) | A native Senu app loads the task as the *top-level* page (not a frame) | Frame headers don't apply to top-level navigation, so it renders — but some hosts block WebViews, and it doesn't change the trust model | S2S webhook (§3) |

**The trust channel (§3) is identical in all three tiers.** The tier only changes how
the task is *displayed*; the signed completion is what pays. So the safe default for a
partner you don't control is **redirect + S2S**, and the iframe is an enhancement that
requires the partner to add the `frame-ancestors` allowlist.

> **Re: "Split the Loot" rendering inside Senu locally.** `decisionlab.click` is the
> **customer's** (Sidira's) domain — Senu does not own it and cannot change its
> headers. For it to render in Senu's iframe, the customer must add
> `frame-ancestors 'self' https://app.senulabs.ai` on `decisionlab.click`. Until then,
> use the **redirect tier**, or — for local development with no task backend at all —
> the dev-only completion simulator (`apps/pwa/app/api/dev/complete`, the "Simulate
> task completion" button) which stands in for the partner's signed webhook.

---

## 6. End-to-end example

```
1. Participant taps "Split the Loot" in Senu.
   Senu issues attempt token = "atk_abc123", launches:
   https://decisionlab.click/split-the-loot
       ?participant_id=atk_abc123
       &redirect=https://api.senulabs.ai/complete?token=atk_abc123

2. The task reads participant_id=atk_abc123, randomizes the player to arm "B",
   they play for 142s and pass the attention check.

3. The task's BACKEND posts to https://api.senulabs.ai/complete:
     body = {
       attempt_id: "dl_77f1",
       token: "atk_abc123",
       arm: "B",
       attention: true,
       duration_s: 142,
       payload: { rounds: [...], score: 18 },
       payload_checksum: checksumPayload(payload),
       nonce: "9c2e...-uuid",
     }
     x-senu-signature: HMAC_SHA256(hmacSecret, canonicalize(body))

4. Senu verifies signature + every gate → writes completion → releases ₹50 base,
   auto-releases ₹20 effort bonus (clean + attention pass). Pays via RazorpayX.

5. The browser is redirected back to Senu; the participant sees their earnings.
   (Step 5 is cosmetic — step 4 already paid.)
```

---

## 7. Checklist for a customer's engineer

- [ ] Read `participant_id` from the launch URL; keep it for the session.
- [ ] At completion, have your **backend** (never the browser) POST the §3 body.
- [ ] Sign with `HMAC_SHA256(hmacSecret, canonicalize(body))` in the `x-senu-signature`
      header; set `payload_checksum = SHA-256(canonicalize(payload))`.
- [ ] Echo `token` exactly; declare `arm` per the agreed vocabulary (Mode A).
- [ ] Make `nonce` unique per completion; don't retry with the same nonce on success.
- [ ] Ensure `duration_s ≥ minTimeS`.
- [ ] (Iframe tier only) add `frame-ancestors 'self' https://app.senulabs.ai` to the
      task host's CSP.
- [ ] Keep `hmacSecret` server-side. It never appears in a URL, the page, or logs.

See `docs/CUSTOMER_ONBOARDING.md` for the operator-side runbook that provisions the
study, the secret, and the go-live test.
