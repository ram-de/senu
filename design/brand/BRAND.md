# Senu — Logo & Brand Mark

> One-page brand reference for the Senu wordmark and mark. Source of truth for
> identity rules: `design/system/DESIGN.md` §1–§3. Tokens: `design/system/tokens.css`.
> Senu is a sibling to Sidira (the lab), not a clone — a warm, India-native
> behavioral-data app for Tamil Nadu college students.

## The two assets

- **Wordmark — `wordmark.svg`** — the Latin **"Se•nu"** set in **Anek 700**, maroon
  `#7A1F2B`. The **"•" is the brand atom**: a small struck-disc carrying a **2px
  signal-lime `#C8FF3D` tick** at upper-right. It sits mid-word where the Tamil
  "செ•நு" carries its dot, so both scripts share one silhouette.
- **Mark — `mark.svg`** — Sidira's six-blade aperture re-cut as a **struck-coin**:
  a maroon rim, a six-blade aperture as the coin face, and **one 2px lime tick on a
  single blade**. This is the app icon / favicon and the *only participant-facing
  place lime appears.*
- **Lockup — `lockup.svg`** — mark left, wordmark right, optically centered. The
  masthead / receipt-footer / store-listing form.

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
| Wordmark | **20px cap-height** | below this the lime tick is dropped; the maroon disc remains |
| Mark | **32px** | full aperture + tick renders cleanly |
| **Favicon / 16px mark** | — | **drop the tick, collapse the aperture to a filled maroon coin** (`mark` variant: rim + center disc). The tick cannot render honestly at 16px, so it is removed rather than smeared. |

## The lime-tick rule

- Lime `#C8FF3D` appears **only** as the **2px tick** — on the wordmark disc and on
  one blade of the mark. Nowhere else.
- It **never fills, never strokes a shape, never appears on any participant money
  surface**, and is **dropped entirely below ~20px (wordmark) / 16px (mark)**.
- This is the single sanctioned Sidira-family "gene." Treat it as quarantined
  (DESIGN.md §9; a CI lint is planned per §10.3).

## Color usage

| Surface | Wordmark / mark color | Tick |
|---|---|---|
| Light (`#FBF9F4` paper / `#FFFFFF`) | maroon `#7A1F2B` | lime `#C8FF3D` |
| Ink dark (`#14110E`) | warm off-white `#F4ECEC` | lime `#C8FF3D` |
| On maroon (`#7A1F2B`) | warm off-white `#FBF4F1` | lime `#C8FF3D` |

- **Never** put marigold `#F2A516` or payout-green `#1B7A4B` in the logo.
- On dark, maroon does **not** lift to `--senu-primary-dark` for the logo — it
  becomes a warm off-white so the mark stays high-contrast; only the tick keeps lime.

## Do

- Use the supplied SVGs; reuse, never recreate as raster.
- Keep the disc optically centered on the lowercase midline of "Se•nu."
- Keep all strokes at the locked weights (rim 6 / aperture 4.5 / seam 3.5 / tick 2,
  in the 128 viewBox).
- Use the bilingual "Se•nu / செ•நு" lockup **only** as a secondary, in Tamil mode
  or on bilingual brand surfaces.

## Don't

- ❌ No gradients, bevels, drop-shadows, or glow on the mark or wordmark.
- ❌ No diya / kolam / temple / rangoli ornament; no gold.
- ❌ No marigold or payout-green in the logo; lime only as the 2px tick.
- ❌ Don't make Tamil the primary lockup, and don't stack the bilingual form by
  default — English is the default (DESIGN.md §3, §9).
- ❌ Don't enlarge, recolor, or fill the lime tick; don't keep it below its min size.
- ❌ Don't repeat the full aperture as the wordmark dot in body/nav contexts
  (Option B is hero-only).

## Files

- `wordmark.svg` — recommended Se•nu wordmark (maroon ink, lime tick), transparent.
- `mark.svg` — aperture/coin mark, square viewBox, single lime tick.
- `lockup.svg` — mark + wordmark horizontal lockup.
- `logo.html` — selection page with all treatments, scales, and the bilingual secondary.

*Footer line for brand surfaces:* **ஒரு Sidira தயாரிப்பு · A Sidira product.**
