# Senu Design Council — provenance

Run 2026-06-21. Method: 5 design directions (each grounded in a different design
skill) → 3 judges scored every direction on 6 axes (distinctiveness, audienceFit,
trust, culturalResonance, feasibility, cohesion; max 60×3=180) → synthesis picked a
winner and grafted the best of the rest. Workflow: `senu-design-council`.

## Ranking
| Rank | Direction | Lens | Score | Outcome |
|---|---|---|---|---|
| 1 | **Mela — The Festival Ledger** | impeccable (systematic+distinctive) | 101 | **WINNER / backbone** |
| 2 | PULSE — the coin-drop system | design-motion-principles | 89 | graft: frequency-gated motion + always-visible balance |
| 3 | Kaasu — The Tactile Coin | ui-ux-pro-max | 79 | graft: one-voice bilingual insight (delivered via Anek, not Baloo); its squish/coin-drop became a **guardrail** (refuse-list) |
| — | Kaasu — The Honest Ledger | Tamil/India brand-trust | (name-collision, scored 0 in agg) | graft: bilingual stacking rule + passbook model + live-validated UPI input |
| — | SENTHU — "Pori" (the spark) | design-taste-frontend | (name-collision, scored 0 in agg) | graft: shared-element `layoutId` flow spine |

> The two 0s are aggregation artifacts (duplicate/similar names broke judge↔direction
> name-matching), not judge verdicts — both directions were drafted in full and
> donated concrete tactics to the synthesis.

## Why Mela won
It is the only direction that makes the **payout artifact the literal center** of the
system AND solves trust with a culturally-native object (the *thunduppadi*
receipt-book TN students/shopkeepers already trust) rather than a generic fintech
coin. The research sharpens it: Senu pays below Prolific's floor, so it must win on
**legitimacy + instant honest payout** — exactly Mela's bet.

## Grafts (each fixes a gap the judges flagged in the winner)
- **PULSE → frequency-gated motion** (springs only on rare money moments; everything
  else ≤120ms). The single most important graft — Mela lacked the low-end-Android
  perf contract. Plus a persistent always-visible balance bar.
- **SENTHU → `layoutId` flow spine** (Start morphs into Get-Paid; card grows into
  brief). Stitches Mela's discrete moments into one continuous 5-min backbone.
- **Kaasu-Honest-Ledger → bilingual stacking rule** (Tamil primary + English 0.85×
  on key labels only) + **passbook** earnings model + live-validated UPI-ID input.
- **Kaasu-Tactile → guardrail, not feature**: its judged failure (squish + coin-drop
  + haptics near money = casino/sketchy read, + jank by the 50th completion) is
  encoded into the refuse-list. Its real insight (one warm bilingual voice) is kept,
  but via Anek, defusing the kids-app read.

## Decisive calls
- **Distinct Senu identity, sibling to Sidira** (all four serious directions reached
  this independently — settled). Inherit grammar (tnum, hairline depth, accent
  budget, refuse-list), not skin. Lime quarantined to mark-tick + admin.
- Payout-green is **sacred** (confirmed money only). Marigold ≤12%/screen.

See `DESIGN.md` for the unified system and `tokens.css` for values. Full raw council
output is in the workflow transcript (not committed — large).

## Open questions carried into build
Receipt fidelity vs real UPI screens · Anek Tamil hinting on low-end Android · CI
lint for the lime/maroon quarantine · marigold-vs-warn hue separation on cheap LCDs ·
DPDP consent surface (gated on legal read) · dark-mode scope for Phase 1 · task-card
illustration asset brief (kitsch risk).
