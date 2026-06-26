import { describe, it, expect } from "vitest";
import {
  computeBeatTheClockPayout,
  buildDefaultBeatTheClockSpec,
  BEAT_THE_CLOCK_DEALS_V2,
  BTC_DEFAULT_SESSION_DURATION_S,
  BTC_EARNED_ABOVE_BAR_PAISE,
  BTC_EARNED_PAISE_SD_PAISE,
  type BtcDeal,
} from "../src/index.js";

/**
 * Beat the Clock — the NON-CEILING simulation (Experiment 2 fix).
 *
 * PURPOSE. The original primary outcome `converted = claims.length > 0` ceilinged at
 * ≈100% — clearing the ₹20 floor takes ~3 fast deals in ~30s of a 120s session — so
 * the lever could not move it: no variance, no detectable effect. Experiment 2
 * replaces it with the CONTINUOUS realized clamped ₹ (`earnedPaise = payout.payoutPaise`,
 * server-derived from the arm-invariant payout) as the primary, plus a binary
 * `earnedAboveBar = payoutPaise >= BTC_EARNED_ABOVE_BAR_PAISE` sign-companion.
 *
 * This test plays a SPREAD of DETERMINISTIC synthetic participants (NO Math.random —
 * each player is a pure function of its integer index) against the REAL
 * `BEAT_THE_CLOCK_DEALS_V2` pool at the 120s default, computes the realized-₹
 * distribution through the SAME `computeBeatTheClockPayout` the server uses, and
 * ASSERTS the outcome is NOT ceilinged:
 *   (a) the `earnedPaise` distribution has REAL variance (not piled at one bound);
 *   (b) `earnedAboveBar` splits ~40–60% (asserted 0.35–0.65), NOT ~100%.
 *
 * It is ALSO the evidence the prereg cites for the BAR + the SD that feeds the
 * mean-difference power calc (`requiredBeatTheClockMeanSampleSize`): the printed
 * split % + SD are the figures registered in `BEAT_THE_CLOCK_EXPERIMENT_2.md`.
 *
 * It is a SIMULATION OF PLAYER POLICIES, not of the lever effect — it shows the
 * OUTCOME bears variance; the lever's by-arm shift in `earnedPaise` is the measured
 * effect at run time (correct, the signal — not modelled here).
 */

const POOL = BEAT_THE_CLOCK_DEALS_V2;
const SESSION_S = BTC_DEFAULT_SESSION_DURATION_S; // 120
const BOUNDS = buildDefaultBeatTheClockSpec().payoutBounds; // ₹20 / ₹80 (V2 uplift)

/**
 * A deterministic synthetic player, indexed (no RNG). Two integer-derived dials:
 *   - effort  ∈ [0,1]: the FRACTION of the 120s session the player actually spends
 *     claiming before they stop (laziness ↔ diligence). A low-effort player banks
 *     near-nothing → the floor; a high-effort player fills the clock.
 *   - greed   ∈ [0,1]: how the player ORDERS the feed. greed→1 chases the biggest ₹
 *     values (value sort); greed→0 optimises ₹-per-second (efficiency sort). This
 *     spans the genuine value↔efficiency tradeoff the pool is tuned around.
 *
 * The player greedily claims from its preference order, paying real `timeCostS`,
 * while cumulative time stays within its effort budget AND the session. The realized
 * ₹ is the SAME clamp the server computes (`computeBeatTheClockPayout`).
 */
function playerClaimedIds(effort: number, greed: number): string[] {
  // Preference order: blend value rank and efficiency rank by `greed`. A pure,
  // deterministic key — value chase (greed=1) vs rate optimise (greed=0).
  const ranked: { id: string; key: number }[] = POOL.map((d: BtcDeal) => {
    const efficiency = d.valuePaise / d.timeCostS; // paise per second
    // Normalize both onto a comparable scale, then blend. Higher key = picked first.
    const valueKey = d.valuePaise; // up to 3000
    const effKey = efficiency * 30; // ~ up to 2640, comparable magnitude
    return { id: d.id, key: greed * valueKey + (1 - greed) * effKey };
  });
  ranked.sort((a, b) => b.key - a.key || a.id.localeCompare(b.id));

  const timeBudget = effort * SESSION_S;
  const claimed: string[] = [];
  let spent = 0;
  for (const { id } of ranked) {
    const deal = POOL.find((d) => d.id === id)!;
    if (spent + deal.timeCostS <= timeBudget && spent + deal.timeCostS <= SESSION_S) {
      claimed.push(id);
      spent += deal.timeCostS;
    }
  }
  return claimed;
}

/** Realized clamped ₹ for one player, via the SERVER's payout function. */
function earnedPaiseFor(effort: number, greed: number): number {
  const res = computeBeatTheClockPayout({
    claimedDealIds: playerClaimedIds(effort, greed),
    pool: POOL,
    bounds: BOUNDS,
    sessionDurationS: SESSION_S,
  });
  return Number(res.payoutPaise);
}

/** The full deterministic population: an EFFORT × GREED grid (index-varied, no RNG). */
function population(): number[] {
  const out: number[] = [];
  const EFFORT_STEPS = 21; // effort ∈ {0.00, 0.05, …, 1.00}
  const GREED_STEPS = 21; // greed  ∈ {0.00, 0.05, …, 1.00}
  for (let i = 0; i < EFFORT_STEPS; i++) {
    for (let j = 0; j < GREED_STEPS; j++) {
      const effort = i / (EFFORT_STEPS - 1);
      const greed = j / (GREED_STEPS - 1);
      out.push(earnedPaiseFor(effort, greed));
    }
  }
  return out;
}

function mean(xs: number[]): number {
  return xs.reduce((s, x) => s + x, 0) / xs.length;
}
function sd(xs: number[]): number {
  const m = mean(xs);
  const v = xs.reduce((s, x) => s + (x - m) * (x - m), 0) / xs.length;
  return Math.sqrt(v);
}

describe("Beat the Clock — non-ceiling outcome simulation (Experiment 2)", () => {
  const pop = population();
  const aboveBarRate =
    pop.filter((p) => p >= BTC_EARNED_ABOVE_BAR_PAISE).length / pop.length;
  const earnedSd = sd(pop);
  const earnedMean = mean(pop);
  const atFloor = pop.filter((p) => p === BOUNDS.minPaise).length / pop.length;
  const atCap = pop.filter((p) => p === BOUNDS.maxPaise).length / pop.length;

  it("prints the registered distribution figures (BAR split %, earnedPaise SD)", () => {
    // These printed figures are what the prereg cites (§6 split %, §7 SD → power).
    const sweep = [3500, 4000, 4300, 4500, 5000]
      .map(
        (bar) =>
          `₹${bar / 100}=${((pop.filter((p) => p >= bar).length / pop.length) * 100).toFixed(0)}%`,
      )
      .join(" ");
    // eslint-disable-next-line no-console
    console.log(
      `[BTC sim] n=${pop.length} mean=₹${(earnedMean / 100).toFixed(1)} ` +
        `sd=${earnedSd.toFixed(0)}paise (₹${(earnedSd / 100).toFixed(2)}) ` +
        `earnedAboveBar(₹${BTC_EARNED_ABOVE_BAR_PAISE / 100})=${(aboveBarRate * 100).toFixed(1)}% ` +
        `atFloor=${(atFloor * 100).toFixed(1)}% atCap=${(atCap * 100).toFixed(1)}% | sweep ${sweep}`,
    );
    expect(pop.length).toBeGreaterThan(100);
  });

  it("(a) earnedPaise has REAL variance — not piled at one bound", () => {
    // A ceilinged outcome would pile at a single bound (SD≈0). Require a substantial
    // spread AND that neither bound holds a majority of the mass.
    expect(earnedSd).toBeGreaterThan(800); // > ₹8 SD — genuine spread
    expect(atFloor).toBeLessThan(0.5);
    expect(atCap).toBeLessThan(0.5);
  });

  it("the V2 uplift lifts the mean to ≈₹43 from the TOP, not by raising the floor", () => {
    // The recruiting goal: lift the average realized payout from the V1 ≈₹33 to ≈₹43.
    // The uplift is applied at the top (deal values + cap), so the FLOOR stays ₹20 and
    // floor-bunching DROPS below the V1 ~28% — opening the downside the loud→lower
    // hypothesis needs (a higher floor would censor it). The cap still binds at a low
    // rate (≤8%), so the top isn't re-ceilinged.
    expect(BOUNDS.minPaise).toBe(2000); // floor UNCHANGED at ₹20
    expect(BOUNDS.maxPaise).toBe(8000); // cap raised to ₹80
    expect(earnedMean).toBeGreaterThanOrEqual(4100); // ≈₹43 (≥ ₹41)
    expect(earnedMean).toBeLessThanOrEqual(4500); // ≈₹43 (≤ ₹45)
    expect(atFloor).toBeLessThan(0.28); // floor-bunch BELOW the V1 ~28%
    expect(atCap).toBeLessThanOrEqual(0.08); // cap still binds at a low rate
  });

  it("(b) earnedAboveBar splits ~40–60% (NOT ~100% like the old `converted`)", () => {
    expect(aboveBarRate).toBeGreaterThanOrEqual(0.35);
    expect(aboveBarRate).toBeLessThanOrEqual(0.65);
  });

  it("the registered earnedPaise SD (fed to the power calc) matches the live sim", () => {
    // The power gate is sized with BTC_EARNED_PAISE_SD_PAISE; if a pool retune moved
    // the live SD, the registered figure would be stale and the gate mis-sized. Pin
    // it (rounded to whole paise) so the two can never silently drift apart.
    expect(Math.round(earnedSd)).toBe(BTC_EARNED_PAISE_SD_PAISE);
  });

  it("the OLD `converted` (≥1 claim) would have ceilinged — contrast check", () => {
    // Every player who spends ANY effort claims at least the fast `quick` deal, so
    // `converted` is ≈1 across the population (the flaw Experiment 2 fixes). Players
    // with effort 0 claim nothing; the rest (the vast majority) all convert.
    const convertedRate =
      pop.length > 0
        ? population()
            .map((_, idx) => idx)
            .filter((idx) => {
              const EFFORT_STEPS = 21;
              const GREED_STEPS = 21;
              const i = Math.floor(idx / GREED_STEPS);
              const effort = i / (EFFORT_STEPS - 1);
              return playerClaimedIds(effort, (idx % GREED_STEPS) / (GREED_STEPS - 1))
                .length > 0;
            }).length / pop.length
        : 0;
    // The old binary is far more ceilinged than the new bar — the whole point.
    expect(convertedRate).toBeGreaterThan(aboveBarRate);
    expect(convertedRate).toBeGreaterThan(0.9);
  });
});
