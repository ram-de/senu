# Senu — Logo & Brand Mark

> One-page brand reference for the Senu wordmark and mark. Source of truth for
> identity rules: `design/system/DESIGN.md` §1–§3. Tokens: `design/system/tokens.css`.
> Senu is a sibling to Sidira (the lab), not a clone — a warm, India-native
> behavioral-data app for Tamil Nadu college students.

## The two assets

- **Wordmark — `wordmark.svg`** — the Latin **"Se•nu"** set in **Anek 700**, maroon
  `#7A1F2B`. The **"•" is the brand atom**: a small **solid maroon struck-disc** (no
  tick). It sits mid-word where the Tamil "செ•நு" carries its dot, so both scripts
  share one silhouette.
- **Mark — `mark.svg`** — Sidira's six-blade aperture re-cut as a **struck-coin**:
  an **all-maroon** rim and six-blade aperture as the coin face. This is the app
  icon / favicon. No lime appears in the mark.
- **Lockup — `lockup.svg`** — mark left, wordmark right, optically centered. The
  masthead / receipt-footer / store-listing form.

## Status — ADOPTED (founder sign-off 2026-06-21)

**Option A is the canonical Senu mark.** Founder approved at the design gate. The
canonical assets are `wordmark.svg` (Option A, all-maroon, solid struck-disc "•"),
`mark.svg` (all-maroon coin), and `lockup.svg`. Do not recreate them; reuse these
files. Lime is reserved exclusively for the operator/admin live accent — never the
logo, mark, or any participant surface (DESIGN.md §1).

## Recommendation

**Use Option A — the struck-disc dot — as the primary wordmark.** It treats the
"•" as a clean piece of punctuation rather than a logo gimmick: it reads as a
friendly dot to an 18-year-old and as a one-blade quotation of Sidira's diaphragm
to a researcher, while staying legible and premium down to nav size. The full
aperture belongs in the **mark**, not repeated inside the wordmark — Option B
(coin-as-dot) creates two competing apertures at lockup size and muddies under
32px, so it is reserved for hero/splash only. Option C (tight monogram) is the
app-label/cramped-nav variant; Option D is the official horizontal lockup.

## Clearspace

- **Wordmark / lockup:** keep clear space on all sides equal to the **height of the
  "S"** (the cap height). Nothing — type, rule, or image edge — enters that zone.
- **Mark:** clear space = **¼ of the mark's diameter** on all sides.

## Minimum sizes

| Asset | Min size | Behavior |
|---|---|---|
| Wordmark | **20px cap-height** | the solid maroon disc reads cleanly at every size |
| Mark | **32px** | full aperture renders cleanly |
| **Favicon / 16px mark** | — | **collapse the aperture to a filled maroon coin** (`mark` variant: rim + center disc). The aperture detail cannot render honestly at 16px, so it is simplified rather than smeared. |

## No lime in the logo

- The logo carries **no lime**. Per DESIGN.md v1.4, signal-lime is
  reserved **exclusively for the operator/admin live accent** — never in the logo,
  mark, or any participant-facing surface.
- The wordmark "•" is a **solid maroon struck-disc** and the mark is **all-maroon**.
- Maroon `#7A1F2B` carries the brand and all structure (DESIGN.md §9; a CI lint
  guarding lime out of participant surfaces is planned per §10.3).

## Color usage

| Surface | Wordmark / mark color |
|---|---|
| Light (`#FBF9F4` paper / `#FFFFFF`) | maroon `#7A1F2B` |
| Ink dark (`#14110E`) | warm off-white `#F4ECEC` |
| On maroon (`#7A1F2B`) | warm off-white `#FBF4F1` |

- **Never** put marigold `#F2A516`, payout-green `#1B7A4B`, or signal-lime
  in the logo.
- On dark, maroon does **not** lift to `--senu-primary-dark` for the logo — it
  becomes a warm off-white so the mark stays high-contrast.

## Do

- Use the supplied SVGs; reuse, never recreate as raster.
- Keep the disc optically centered on the lowercase midline of "Se•nu."
- Keep all strokes at the locked weights (rim 6 / aperture 4.5 / seam 3.5,
  in the 128 viewBox).
- Use the bilingual "Se•nu / செ•நு" lockup **only** as a secondary, in Tamil mode
  or on bilingual brand surfaces.

## Don't

- ❌ No gradients, bevels, drop-shadows, or glow on the mark or wordmark.
- ❌ No diya / kolam / temple / rangoli ornament; no gold.
- ❌ No marigold, payout-green, or lime in the logo — the logo is maroon only.
  Lime is the operator/admin live accent, never the logo.
- ❌ Don't make Tamil the primary lockup, and don't stack the bilingual form by
  default — English is the default (DESIGN.md §3, §9).
- ❌ Don't repeat the full aperture as the wordmark dot in body/nav contexts
  (Option B is hero-only).

## Files

- `wordmark.svg` — recommended Se•nu wordmark (maroon ink, solid maroon disc), transparent.
- `mark.svg` — aperture/coin mark, square viewBox, all maroon.
- `lockup.svg` — mark + wordmark horizontal lockup.
- `logo.html` — selection page with all treatments, scales, and the bilingual secondary.

*Footer line for brand surfaces:* **ஒரு Sidira தயாரிப்பு · A Sidira product.**
