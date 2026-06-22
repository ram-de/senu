# Senu — Deploy Runbook

Everything needed to host Senu is in the repo. This is the agent-and-human runbook:
local exploration, the container build, migrations, secrets, and the production
topology. What it *cannot* do for you is the founder launch gate at the bottom —
those are external accounts and approvals, not code.

---

## 1. Topology

Two Next.js apps + one Postgres. Three subdomains:

| Host | Serves | Container target | Port |
|------|--------|------------------|------|
| `app.senulabs.ai` | Participant PWA (onboard → tasks → earnings) | `pwa` | 3000 |
| `console.senulabs.ai` | Operator console (studies, completions, exports) | `console` | 3000 |
| `api.senulabs.ai` | S2S endpoints — `/api/complete` (task→ledger HMAC webhook), `/api/payouts/webhook` | `console` | 3000 |

`api.` and `console.` are the **same** container (the console app hosts both the
operator UI and the server-to-server routes). Point both hostnames at it; the routes
don't collide. `app.` is the PWA. Postgres is private — only the two apps reach it.

The PWA and console **share one Postgres**: a participant's completion lands in the DB
and the operator sees it. That shared state is the whole product, so both apps must get
the same `DATABASE_URL`.

---

## 2. Explore it locally

### 2a. Fast UI path — no Docker, no Postgres
Each app on its own in-memory store (the two sides don't share state, but every screen
and flow works). The participant OTP code is shown **on screen** at the verify step —
there is nothing to bypass.

```bash
pnpm install
pnpm --filter @senu/pwa     exec next dev -p 3000   # → http://localhost:3000
pnpm --filter @senu/console exec next dev -p 3100   # → http://localhost:3100
```

- **Participant:** open `:3000`, enter any Indian mobile (e.g. `9876543210`), tap send —
  the 6-digit code appears right under the input ("dev code: NNNNNN"). The demo study
  **"Split the Loot"** (₹50 base + ₹20 bonus) is pre-seeded in memory.
- **Operator:** open `:3100/login`, token `dev-only-operator-token`. NOTE: the console
  hard-requires a DB for its data routes — without `DATABASE_URL` the login page renders
  but data screens error. For the operator side, use the connected stack below.

### 2b. Connected stack — shared Postgres (PWA + console see each other)
The real topology end to end: a PWA completion shows up in the console and the export
runs over real rows. **Run the apps in dev mode against a Compose Postgres** — not the
built images. (A Next *production build* inlines `NODE_ENV=production`, so the built
images use secure-only cookies and suppress the on-screen dev OTP code — you can't log
into them over plain http. Dev mode keeps non-secure cookies + the on-screen code AND
shares the one DB.)

```bash
docker compose up                         # postgres + migrate + seed (idempotent), then idles
# in two more terminals — both apps on the SAME DB:
DATABASE_URL=postgres://senu:senu@localhost:5432/senu \
SENU_PII_ENC_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= \
  pnpm --filter @senu/pwa     exec next dev -p 3000     # → http://localhost:3000
DATABASE_URL=postgres://senu:senu@localhost:5432/senu \
  pnpm --filter @senu/console exec next dev -p 3100     # → http://localhost:3100  (login: dev-only-operator-token)
```

Now a participant onboards on `:3000` (dev code on screen), plays the seeded study, and
the operator on `:3100` sees the completion and can run the export over it.

### 2c. Prod-topology validation — the built images
Proves the deploy artifacts build, boot, serve, and migrations apply — the same images
that ship to `*.senulabs.ai`:

```bash
docker compose --profile full up --build
#   PWA → :3000   Console → :3100   Postgres → :5432
```

Auth'd flows over http are production-gated here (secure cookies / real WhatsApp) — that's
expected; validate logged-in behavior via the dev-mode apps in §2b. All secrets in
`docker-compose.yml` are dev-grade and must never reach prod.

---

## 3. Build & run the production images

```bash
docker build --target pwa     -t senu-pwa:latest     .
docker build --target console -t senu-console:latest .
docker build --target migrate -t senu-migrate:latest .   # one-shot tool image
```

Each app image is a Next.js **standalone** bundle — no pnpm, no source, no devDeps.
Run them behind your TLS terminator / reverse proxy with the full env from §4:

```bash
docker run -p 3000:3000 --env-file .env senu-pwa:latest
docker run -p 3100:3000 --env-file .env senu-console:latest   # distinct host port
```

In real deployment each image gets its own host/DNS name behind TLS, so the duplicate
container port `3000` never collides — only the host-side port mapping must differ when
co-locating, as above.

In production the images default to `NODE_ENV=production`, so cookies are `secure`
(requires HTTPS at the edge) and the dev OTP echo is off (real WhatsApp required — see gate).

---

## 4. Secrets

`.env.example` is the canonical checklist. The apps **hard-fail at boot in production**
if any required secret is missing (`apps/*/lib/env.ts` → `requireSecret`). Generate fresh
per deploy — never reuse the compose dev values:

```bash
openssl rand -hex 32      # SENU_SESSION_SECRET, SENU_PII_SALT, SENU_OTP_SALT,
                          # SENU_OPERATOR_SESSION_SECRET, SENU_PANEL_EXPORT_SALT,
                          # SENU_RECONCILE_TOKEN, SPLIT_THE_LOOT_HMAC, RAZORPAYX_WEBHOOK_SECRET
openssl rand -hex 24      # OPERATOR_TOKEN
openssl rand -base64 32   # SENU_PII_ENC_KEY (32-byte AES-256; required once a DB is attached)
```

`SENU_PII_ENC_KEY` is **rotation-sensitive**: it reversibly encrypts opt-in alert phones.
Rotate only with a re-encryption migration, or you orphan existing ciphertext.

The console's S2S routes (`/api/complete`, payout webhook, bonus release) need three
**ledger account IDs** that are not chosen but generated by `db:seed` — see §5. Set
`SENU_LEDGER_COST_ACCOUNT_ID` / `_PAYOUT_ACCOUNT_ID` / `_CASH_ACCOUNT_ID` plus
`SENU_COMPLETION_PRICE_PAISE` before routing traffic, or those routes 500 at request time
(the console still boots without them).

---

## 5. Migrations

Drizzle SQL migrations live in `packages/db/migrations/` with a `_journal`. Apply pending
ones against `DATABASE_URL`:

```bash
# via the migrate image (CI builds this target):
docker run --env DATABASE_URL=... senu-migrate:latest

# or directly from a checkout:
pnpm --filter @senu/db db:migrate
```

Seed the demo study once (idempotent, keyed on the study name):

```bash
DATABASE_URL=... SPLIT_THE_LOOT_HMAC=... pnpm --filter @senu/db db:seed
```

`db:seed` **prints the generated ledger account IDs** on its final line, e.g.:

```
seed: study <id> · cost <uuid> · payout <uuid> · cash <uuid>
```

Copy those into `SENU_LEDGER_COST_ACCOUNT_ID` / `_PAYOUT_ACCOUNT_ID` / `_CASH_ACCOUNT_ID`
in the console's env (they're random per fresh DB — they can't be pre-baked). In Compose's
`full` profile, read them from `docker compose logs seed`.

**Order on every deploy that ships schema changes:** `migrate` → `seed` (capture ledger IDs)
→ set console ledger env → (new app image) → restart. Run `migrate` to completion *before*
routing traffic to a new app build.

---

## 6. CI

`.github/workflows/ci.yml` runs on every push/PR: `typecheck` → `test` → `build`, plus a
Docker job that builds all three targets (build gate, no push). Wire image push +
deploy to your host of choice on top of the `docker` job once the registry is chosen.

---

## 7. Founder launch gate (NOT code — external accounts/approvals)

Hosting is ready the moment these clear. Until then the app runs on dev providers and
cannot take real participants or move real money:

- [ ] **Host + DNS** — run the three images somewhere; point `app.` / `console.` / `api.`
      `.senulabs.ai` at them with TLS. (Apex is currently parked; subdomains have no DNS.)
- [ ] **Postgres** — a managed instance (Supabase-compatible); set `DATABASE_URL`.
- [ ] **RazorpayX KYC** — business KYC, then `SENU_PAYOUT_PROVIDER=razorpayx` +
      `RAZORPAYX_KEY_ID` / `_KEY_SECRET` / `_ACCOUNT_NUMBER` + `RAZORPAYX_WEBHOOK_SECRET`.
      Note: the payout selector **refuses the dev seam in production** (no insecure money
      fallback), so until RazorpayX is set the payout settlement routes (reconcile /
      webhook / operator payout) are unavailable in a production build — the dev payout
      provider runs only in non-production (the dry-run harness / `pnpm dev`).
- [ ] **WhatsApp / Meta** — business verification + approved templates, then
      `SENU_OTP_PROVIDER=whatsapp` + `WHATSAPP_TOKEN` / `_PHONE_ID` / `_TEMPLATE` (OTP).
      For new-study push alerts also set `SENU_NOTIFY_PROVIDER=whatsapp` +
      `WHATSAPP_ALERT_TEMPLATE` (a SEPARATE approved template), or
      `SENU_NOTIFY_PROVIDER=dev` to explicitly no-op. Until then: dev OTP (code echoed
      on screen, non-production only).
- [ ] **Real participants** — concierge onboarding of TN college students.
- [ ] **Legal** — DPDP Act 2023 + TDS posture for collecting behavioral data, paying via
      UPI, and selling anonymized datasets.
- [ ] **Sidira–Senu data agreement** — fixes the final panel-export ingest contract
      (the dry-run harness, `packages/core/test/feederPipeline.test.ts`, proves the pipeline
      against the *current* schema).
