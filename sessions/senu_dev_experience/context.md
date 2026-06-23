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

- [x] **PR #72 (main c8030a9): harden task-runner failure paths.** Founder hit
      "who is the millionaire" (task_url `https://google.com` → X-Frame-Options blocks
      the iframe → blank viewport; "I've finished — check my work" polls the real S2S
      webhook that never lands locally → spins → silent bounce). Fixes: `TaskRunner`
      always shows a quiet "Task not showing? Open in a new tab ↗" escape hatch
      (X-Frame blocks can't be detected from JS; the launch URL still carries the S2S
      redirect); `onReturn` surfaces a calm `completion_pending_msg` notice on the list
      instead of bouncing silently. en+ta; no money/auth logic touched. codex clean.
- [x] **#68 → PR (this branch `feat/study-edit-v2`): editable study + delete-if-empty.**
      Completes the study lifecycle (create → edit → lock #66 → delete-if-empty).
      Integrity gate (pure `resolveStudyUpdate`, shared by the Drizzle repo + the test
      fake, enforced server-side in one `FOR UPDATE` txn that reads the completion
      count): 0 completions = fully editable + deletable; ≥1 = `name`/`title` only,
      `targetCompletions` raise-only (never below completed), FROZEN
      {mode,taskUrl,pricePaise,bonusPaise,armField,armValues,minTimeS} reject on a real
      change (idempotent same-value resend dropped), NOT deletable. `PATCH`+`DELETE` at
      `/api/operator/studies/[studyId]` (operator-gated, UUID-validated, bigint-safe
      serialization). Delete cleans FKs in-txn (notifications/targeting/attempts deleted,
      `quality_observations.study_id` NULLED to preserve the append-only DPDP audit).
      No `description` column on studies (omitted). Console UI mirrors the gate as
      affordance (frozen inputs disabled w/ hint, cap min=completed, Delete hidden when
      non-empty). Verified beyond the agent: tsc core+db+console, 374 core + 80 db +
      90 console tests, build; real-DB RUNTIME PASSes (live study refused frozen edit +
      delete; throwaway create→full-edit→delete→gone; fraud-flagged 0-comp delete;
      live-attempt freeze + expiry release; uncapped-issue→freeze; lock-read taskUrl).
      codex-HARDENED across 6 rounds (each a NEW edge in the edit↔concurrency surface):
      (1) delete FK-500 on `fraud_flags` (delete flags before attempts in-txn);
      (2) `invalid_arms` gate — experiment edit needs armField + ≥2 armValues
      (create-path parity); (3) UI mode-switch reveals arm inputs (live `mode` state);
      (4) edit↔in-flight-completion freeze — `issued` (within `RESERVATION_GRACE_MS`)
      attempts freeze the frozen FIELDS (not the cap); (5) uncapped `reserveAttempt`
      takes `FOR SHARE` so it serializes with the edit's `FOR UPDATE`; (6) malformed
      PATCH JSON → 400; cap floor = completed + live reservations; and `reserveAttempt`
      returns the task URL read UNDER its lock so a racing edit can't yield a stale
      launch URL. DECISION (founder: "consult codex + decide"): closed every codex
      finding incl. the start-path launch-URL freshness — bounded fix, no payment-math
      change (price/bonus read at verify time). Round 7 then closed the lock-read
      CONSISTENTLY: `reserveAttempt` is now ONE `FOR UPDATE` txn reading taskUrl
      AND the cap from the locked study row (the `FOR SHARE`/uncapped split is
      gone) — a stale "uncapped" pre-lock hint can no longer bypass a cap set
      mid-flight (runtime-proven); the in-memory PWA store mirrors this; and the
      console now mirrors the live-attempt freeze (term fields disabled at 0
      completions while an attempt is in flight, Delete still offered since it
      voids the attempt). Round 8 closed a split-snapshot hole in the gate ITSELF:
      `updateStudy` now counts completions AND live-issued attempts in ONE
      statement (one READ COMMITTED snapshot), so a completion committing mid-gate
      can't read completed=0 + issued=0 and let a frozen edit slip through as the
      first completion lands — the commit is wholly before (→ data) or wholly
      after (→ live attempt), frozen either way (runtime-proven). Round 9 (FINAL,
      hard-capped): P3 cap-input floor now = max(current cap, collected) so the
      browser blocks a raise-only-violating value before submit (fixed inline);
      P2 = a rare 500 when a study is DELETED between startTask's pre-read and
      reserveAttempt's lock — deferred to senu#73 (typed study_not_found; ripples
      across every TaskStore implementor, low-sev graceful-degradation, no
      data/money loss). LOOP CAPPED at 9 rounds per the pre-stated rule (ship
      after final review unless a P0 data/money-loss appears; round 9 = P2/P3
      only). 593 tests (374/80/93/46), all 4 tsc clean. SHIPPED.

## In Progress
- [~] **Task 3 — apply the new design ("நாணயம் / The Seal").** Founder chose branch
      `design/light-default`. LOCKED: default = "Daylight" (warm light), dark = "Oxblood
      Atmosphere" as a Settings option (persist explicit choice; light is the no-signal
      default). NOTE: `design/light-default` only makes the MOCKS light-default — and
      `main` ALREADY has those (index-dark.html exists, index.html is light); nothing to
      ratify. The real work = porting the visual system into the live PWA. Design source:
      `research/redesign/mocks/{index.html (light), index-dark.html (dark), tokens.css,
      logo.svg}` + spec `research/redesign/DESIGN-REDESIGN.md`. Key rules preserved: green
      ONLY on landed money (§9), marigold reward ≤12%, NO lime, restraint ("celebrate the
      seal/receipt, not the money"), Anek + Martian-Mono, verified-blue = credential only.
      **ROLLOUT DECISION (founder, 2026-06-22): in-place, foundation-first, incremental**
      — no feature flag (pre-launch, zero users); PR1 = theme foundation, then ONE PR per
      screen (Onboarding → Home → In-task → Seal payout → Passbook).
   - **PR1 — theme foundation: BUILT + codex-clean (3 rounds), worktree `senu-wt-redesign`,
        branch `feat/redesign-foundation`.** Restructured `apps/pwa/app/globals.css` into a
        two-theme token system: Daylight on `:root` (default), Oxblood on
        `:root[data-theme="dark"]`; every existing `--senu-*` name preserved (values
        remapped to the Seal palette), new Seal tokens added (`--senu-rice`, `--senu-velvet`,
        `--senu-gold-strike`, `--senu-blue`, `--senu-accent-ink`, `--senu-cta`/`-press`).
        No-FOUC blocking init in `layout.tsx` (explicit choice wins; light default; honors
        prefers-color-scheme only with no stored choice; try/catch → light). Daylight/Oxblood
        toggle (`ThemeToggle.tsx`) on the Profile screen — persists + applies live. codex
        round1: rethemed hard-coded reward INK → theme-aware tokens (dark readable). round2:
        decoupled CTA fill from brand text — `--senu-cta` stays DEEP maroon (white-safe ~8:1
        both themes) while `--senu-primary` lifts on velvet for TEXT (the lifted #C75B66
        failed white-text CTAs at 4.1:1). round3 CLEAN. 50 pwa tests; tsc clean; tsconfig/
        next-env untouched. Built by a general-purpose agent in the worktree, verified by me
        (tokens vs mocks, §9 audit, SSR-safety) not its word.
   - **PR2 — Onboarding / First-60s splash: SHIPPED (PR #76, codex-clean).** Restyled ONLY
        the `step === "splash"` markup of `OnboardingFlow.tsx` to mock screen 01 (proof-first
        trust splash): struck-coin mark (canonical `/brand/mark.svg`, NOT the mock's gradient
        logo.svg → BRAND no-gradient rule) + "Se•nu" wordhero, headline w/ marigold "human
        judgment" (`--senu-accent-ink`), three proof cards (⚡ instant UPI · 🚫 no fee · 📒
        every ₹ in passbook), a SAMPLE receipt, PIN warning, "Verify & earn" CTA, "A SIDIRA
        PRODUCT" footer. All copy bilingual via new i18n keys. ALL other steps + onboarding
        logic/state/validation/API untouched. §9 NUANCE: the receipt is the one place
        payout-green appears pre-signup — fenced as an EXAMPLE 3 ways (corner "e.g." badge +
        `<figcaption>` "Example — a past payout to another student" + `<figure aria-label>`),
        sample VPA priya@oksbi; green confined to `.rcpt .tag`/`.amt` only, nowhere else.
        New CSS all token-based (Daylight+Oxblood); receipt = hairline + sharp ledger corners
        + -1.5deg paper tilt, no drop-shadow (§4). 53 pwa tests (OnboardingFlow 3→6, incl. a
        §9 "frames receipt as example" assertion); tsc clean; tsconfig/next-env untouched.
        Verified by me (hex audit, payout-green confinement grep, §9 test) not the agent's word.
   - **PR3 — Home / Opportunity board: SHIPPED (PR #77, codex-clean).** Restyled `TasksList`
        (the "tasks" tab) in `TaskApp.tsx` to mock screen 02: a feed header (confirmed-money
        figure + Verified-Human chip), a "Paid opportunities · N ready" section header, richer
        task cards (icon chip · title · meta row · payout block), and a restyled bottom tab bar
        (Earn/Passbook/You, new icons). Threaded the existing `earnings` object into TasksList
        (no new API). All behaviors kept: skeleton-first, empty, notice banner, full-study
        greyed+disabled, every data-testid, onOpen→brief. §9 (this codebase is STRICT — even
        `totalEarned` renders in INK; green = confirmed `paid` only): header money figure =
        `totalConfirmedFormatted` in payout-green ("Paid to you"), the screen's ONE legit green;
        `totalEarned` beside it in INK; task payouts + bonus MARIGOLD never green; "Pays
        instantly" = ink (a promise, not money). I CAUGHT + TIGHTENED a §9 slip the agent left:
        it had greened the "UPI ready · instant" status line + dot (payment-rail status ≠ landed
        money) — changed to ink-muted text + a trust-blue ready-dot, so green stays sacred to the
        one figure. Verified-Human chip = verified-blue (the one correct blue). Mock's "Earned
        today ₹126" NOT copied (no today-field; would've violated §9). Task type has NO Tamil
        field → `.ta` subtitle omitted (slot ready for a future `titleTa`). 54 pwa tests
        (TaskApp 9→10, +bottom-nav + marigold-amount + feed-header assertions); tsc clean;
        tsconfig/next-env untouched.
   - **PR4 — In-task runner chrome: SHIPPED (PR #78, codex-clean after 1 fix).** KEY REALITY:
        `TaskRunner` is an IFRAME HOST — the partner's task (question/options/Next) loads in a
        full-screen iframe, so mock 03's native question UI is NOT something Senu renders. Ported
        only the Senu CHROME: a LOCKED-reward pill in the head (🔒 + amount, maroon/ink — NEVER
        payout-green, §9: nothing landed mid-task; lock = "not yet yours") + the §8.1 honesty note
        in the foot (mock 03's `.review`: "checked for completion quality · payout starts on
        acceptance · no right answer"). PURE JSX ADDITIONS — zero logic lines removed (verified by
        diff): postMessage/task_completed return-signal, elapsed-timer, onClose/onFinished, iframe
        src+sandbox, new-tab escape hatch, dev-complete gate — all byte-identical. Did NOT fabricate
        a "3/5" step counter (app can't know partner's internal steps). TaskBrief left untouched
        (already Seal-styled + §9-clean). codex P2 (a11y): the locked pill's aria-label was
        REPLACING its visible ₹ child → SR users missed the amount; fixed by composing
        `${reward} — ${locked-label}` + a test asserting the amount is in the accessible name.
        57 pwa tests (TaskApp 9→13: head title+timer+close, locked-not-green, honesty note, CTA +
        escape hatch); tsc clean; tsconfig/next-env untouched.
   - **PR5 — The Seal (payout climax): SHIPPED (PR #79, codex-clean first pass).** Enriched the
        EXISTING §9-disciplined `PayoutSeal` to mock 04: ring-press seal (3 rings + verified check
        stamping once on mount), amount with a single one-shot gold-foil sweep, honest status line,
        a small receipt, "razorpay · upi" trust foot. PRESERVED the contract: `data-confirmed`
        gates payout-green — MAROON "Human verified · sending…" stamp until rupees land, payout-green
        ONLY when `confirmed` (a `paid` payout). HONESTY (§8.1): showed ONLY real rows — Task title
        (plumbed `taskTitle` from `started.task.title` through the `kind:"seal"` mode) + Status;
        OMITTED "Paid to"(VPA) + "UTR" because the status route returns NEITHER — mock's
        priya@oksbi/4421-8830 are placeholders, NOT fabricated (test asserts none appear). REFUSE
        LIST: NO canvas/spark/confetti/coin/particle (mock's `<canvas spark>` deliberately NOT
        ported); only the dignified ring-press + foil, BOTH collapsing under prefers-reduced-motion
        (`.seal-press{transform:none}` + `.seal-foil{opacity:0}`). No copy/share buttons (no real
        UTR → no dead actions). 59 pwa tests (seal: maroon-sending-no-green, green-on-landed,
        real-title + no-fabricated-VPA/UTR, reduced-motion rule); tsc clean. Verified by me
        (refuse-list grep, honesty grep, green-gating audit, no-logic-removed diff). NEXT = PR6
        Passbook + Verified-Human credential (EarningsScreen, mock 05) — the FINAL screen.
   - **PR6 — Verified-Human Passbook (FINAL screen): SHIPPED (PR #80, codex-clean after 3 rounds).**
        Enriched `EarningsScreen` to mock 05: a Verified-Human credential card (initials seal + REAL
        name + verified-blue "Verified Human · since <date>"), a "Total · all paid to your UPI" block,
        per-row real UTRs on landed rows, and a colour legend. Plumbed `name` into EarningsScreen;
        fetched `/api/profile` (same `createdAt` ProfileScreen uses) for the REAL member-since — OMITTED
        if it doesn't load (guarded try/catch + alive flag), never fabricated. §9: pride "earned" figure
        = totalEarned in INK (earned≠landed); "paid to UPI" = totalConfirmed in payout-green; credential
        = verified-blue. I CAUGHT a §5 infinite-loop scan sheen → one-shot sweep on open. codex found
        THREE real honesty bugs in the money UI, all fixed + regression-tested: (1) released base rows
        (created/processing) were mislabeled "quality review" → now "on its way"; only genuinely-held →
        "quality review"; (2) confirmed BONUS rows never showed their `utr` (legend promised one) → now
        surface `e.bonus.utr` (added to the client type); (3) pride sentence rendered dangling "earned ."
        when /api/earnings unloaded → `?? "₹0"` fallback. 67 pwa tests; tsc clean; tsconfig/next-env
        untouched. ★ ALL 6 SCREENS SHIPPED — the full "The Seal" redesign is live on main (PRs #75–#80).
   - **LOCAL PREVIEW (2026-06-22):** founder asked to see it; started `pnpm --filter @senu/pwa dev`
        from the MAIN checkout (root has NO `dev` script — must target the package). Port 3000 was
        held by an unknown process → Next auto-picked **:3003**. Serving PR1–PR3 (PR4 lands after
        merge; restart to pick it up). Main-checkout tsconfig/next-env get clobbered by next dev as
        usual — that's the founder's dev state, not committed.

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
