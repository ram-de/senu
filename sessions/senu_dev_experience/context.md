---
type: session
domain: senu_dev_experience
status: active
started: 2026-06-22
owner: ram-de
---

# Session: senu_dev_experience — close the gaps the founder hits running Senu in dev + ship the features asked for during that pass

## Goal
The founder is exercising Senu end-to-end in the local dev stack (connected to
Postgres on `localhost:3001`). As they hit dead-ends or missing surfaces, fix the
gap and ship the feature — with the same discipline as the build loop (PR-and-merge
as ram-de, strict tsc + tests + build, real-DB runtime verification, codex review,
never trust agent self-report). Then apply a new visual design the founder is
preparing in a separate agent terminal.

## Completed
- [x] **#69 → PR #70 (main e78c1f2): dev completion simulator works with a DB attached.**
      Bug: the dev "▸ Simulate task completion" route 404'd whenever `DATABASE_URL`
      was set, so the loop dead-ended for any console-created study (founder saw a
      silent bounce back to the task list). Fix: dropped the `DATABASE_URL`-disables
      clause — the route now hard-gates on `NODE_ENV==="production"` ONLY. With a DB
      it records through the REAL authority via new `devCompleteWithDb` in
      `apps/pwa/lib/stores.ts` (mirrors console `/api/complete`: verifyCompletion →
      applyCompletion → quality over Postgres), so earnings/ledger/quality populate.
      Signs with the study's resolved HMAC secret + a per-ref DEV FALLBACK
      `senu-dev-secret::<ref>` so hand-created studies (env var unset) still complete.
      Clean-play duration anchored at/above the study's response-time mean+1σ so a
      mature study's z-score gate can't withhold the bonus (codex P2). `onDevComplete`
      no longer swallows failures. Verified to RUNTIME_PASS against a real live attempt.
- [x] **PR #71 (main efafe6f): participant profile screen + sign-out.**
      The bottom-nav Profile tab was a dead `<button disabled>` — no screen existed.
      Built a REAL read-only profile: `GET /api/profile` (participant-gated) → SAFE
      projection {college, collegeType, year, city, lang, trustTier, admissionStatus,
      alertsOptIn:boolean, createdAt}. DECISION: there is no name column and no raw
      phone/UPI (hash-only, A7), so the profile is demographics + status only. The
      masking read lives in `@senu/db` as `createProfileStore` (factory, matches the
      other repos) — refactored away the agent's first cut, which imported drizzle-orm
      directly into the pwa. `POST /api/auth/signout` clears the cookie. Quiet ink
      styling, NO payout-green/marigold. Alerts opt-in = read-only badge. codex clean.

## In Progress
- [ ] **Runner UX hardening (this branch `feat/runner-ux-hardening`).** Founder hit
      "who is the millionaire" (task_url `https://google.com` → X-Frame-Options blocks
      the iframe → blank viewport; then "I've finished — check my work" polls the real
      S2S webhook that never lands locally → spins on "Checking your work…" → silent
      bounce). Neither is a regression, but the failure paths shouldn't be silent. Two
      fixes: (1) `TaskRunner` always shows a quiet "Task not showing? Open in a new
      tab ↗" escape hatch (X-Frame blocks can't be detected from JS, so an always-on
      link is the robust fallback; the launch URL still carries the S2S redirect).
      (2) `onReturn` surfaces a calm `completion_pending_msg` notice on the list
      instead of bouncing with no word. en+ta strings; no money/auth logic touched.

## Next Steps
1. Finish + ship the runner-hardening PR (this branch).
2. **Study-edit + delete-if-empty (#68)** — founder-approved. Integrity gate: 0
      completions = fully editable + deletable; ≥1 = name/title only + raise-cap-only,
      not deletable; frozen fields (mode/taskUrl/price/bonus/arm/minTime). `apps/console`.
3. **Apply the new design** the founder is preparing in another agent terminal.
      DECISION PENDING: which of the 7 `origin/design/*` branches is "the new design"
      (app-no-holds-barred / color-apple / color-glossy / dark-depth / light-default /
      light-mode / oxblood-flow). Ask the founder before applying.

## Key decisions / gotchas
- **STALE-CHECKOUT TRAP:** the founder runs `pnpm dev` from the MAIN checkout
      `/Users/ram/Projects/senu`, but PR-and-merge happens in worktrees → the main
      checkout sits behind origin/main and the running server serves STALE code (the
      #70 fix wasn't in their server until I `git merge --ff-only origin/main` in the
      main checkout + asked them to RESTART). After any merge the founder will exercise
      in dev: FF the main checkout to origin/main.
- The working LOCAL completion path is the dev "Simulate task completion" button, NOT
      "I've finished — check my work" (that's the real S2S path, needs a task backend).
- A task whose host blocks iframe embedding (google.com, decisionlab.click) can't be
      made to render by us — the partner must allowlist Senu's origin or use the
      redirect/new-tab tier (ARCHITECTURE.md #12). The runner escape hatch covers it.
