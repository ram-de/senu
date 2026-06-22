import { describe, expect, it } from "vitest";
import {
  ONBOARDING_BEHAVIORAL_GATE,
  ONBOARDING_MEAN_CAP,
  QUALITY_DIMENSION_CONFIG,
  cellMean,
  clampOnboardingPrior,
  confidence,
  dimensionConfig,
  dimensionDecays,
  effectiveSampleSize,
  mean,
  priorMean,
  recentMean,
  reliabilityWeight,
  seedPrior,
  traitMean,
  updateProfile,
} from "../src/index.js";
import { QUALITY_DIMENSIONS } from "../src/index.js";

const EPS = 1e-9;
const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;

// ===========================================================================
// Small Beta helpers
// ===========================================================================

describe("mean / effectiveSampleSize / confidence", () => {
  it("mean = alpha / (alpha + beta)", () => {
    expect(mean(3, 1)).toBe(0.75);
    expect(mean(1, 1)).toBe(0.5);
  });

  it("effectiveSampleSize = alpha + beta - 2 (Beta(1,1) prior carries 0)", () => {
    expect(effectiveSampleSize(1, 1)).toBe(0);
    expect(effectiveSampleSize(3, 1)).toBe(2);
    expect(effectiveSampleSize(11, 11)).toBe(20);
  });

  it("confidence = 1 - exp(-nEff / nConf), grows with nEff, in [0,1)", () => {
    expect(confidence(1, 1, 4)).toBe(0); // nEff = 0
    expect(confidence(3, 1, 4)).toBeCloseTo(1 - Math.exp(-2 / 4), 12);
    // Monotone increasing in nEff.
    const c1 = confidence(2, 2, 4); // nEff 2
    const c2 = confidence(12, 12, 4); // nEff 22
    expect(c2).toBeGreaterThan(c1);
    expect(c2).toBeLessThan(1);
    expect(c1).toBeGreaterThanOrEqual(0);
  });
});

// ===========================================================================
// Prior seeding (§3)
// ===========================================================================

describe("cellMean — shrinkage to global", () => {
  it("blends cell history with the global mean by pseudo-count", () => {
    // (10·0.8 + 5·0.5) / (10 + 5) = (8 + 2.5)/15 = 0.7
    expect(
      cellMean({ nCell: 10, histCellMean: 0.8, kGlobal: 5, globalMean: 0.5 }),
    ).toBeCloseTo(0.7, 12);
  });

  it("an empty cell falls entirely back to the global mean", () => {
    expect(
      cellMean({ nCell: 0, histCellMean: 0.99, kGlobal: 5, globalMean: 0.4 }),
    ).toBeCloseTo(0.4, 12);
  });

  it("a dense cell trusts its own history (global shrinkage vanishes)", () => {
    const m = cellMean({
      nCell: 10_000,
      histCellMean: 0.8,
      kGlobal: 5,
      globalMean: 0.4,
    });
    expect(m).toBeGreaterThan(0.79);
  });
});

describe("priorMean — cell prior blended with onboarding score", () => {
  it("weights cell vs onboard by k_cell / k_onboard", () => {
    // (4·0.6 + 2·0.9)/(4+2) = (2.4+1.8)/6 = 0.7
    expect(
      priorMean({ kCell: 4, cellMean: 0.6, kOnboard: 2, onboardScore: 0.9 }),
    ).toBeCloseTo(0.7, 12);
  });

  it("k_onboard = 0 ignores the onboarding score entirely", () => {
    expect(
      priorMean({ kCell: 4, cellMean: 0.55, kOnboard: 0, onboardScore: 1 }),
    ).toBeCloseTo(0.55, 12);
  });
});

describe("seedPrior — weak Beta prior with nEff = kSeed", () => {
  it("alpha = 1 + kSeed·m, beta = 1 + kSeed·(1-m)", () => {
    const p = seedPrior({ priorMean: 0.75, kSeed: 4 });
    expect(p.alpha).toBeCloseTo(1 + 4 * 0.75, 12); // 4
    expect(p.beta).toBeCloseTo(1 + 4 * 0.25, 12); // 2
  });

  it("seeded prior's nEff equals kSeed exactly (onboarding cannot label)", () => {
    for (const kSeed of [2, 3, 4]) {
      for (const m of [0, 0.3, 0.85, 1]) {
        const p = seedPrior({ priorMean: m, kSeed });
        // nEff is exactly kSeed (the §3 "onboarding can never label" bound).
        expect(effectiveSampleSize(p.alpha, p.beta)).toBeCloseTo(kSeed, 12);
        // The ACTUAL Beta mean is the prior_mean shrunk toward 0.5 by the
        // Beta(1,1) "+1" base: (1 + kSeed·m)/(2 + kSeed), NOT m itself. This
        // shrinkage is exactly why a weak prior can't carry an extreme label.
        const betaMean = (1 + kSeed * m) / (2 + kSeed);
        expect(mean(p.alpha, p.beta)).toBeCloseTo(betaMean, 12);
      }
    }
  });

  it("a weak seeded prior's Beta mean can never reach an extreme (kSeed=3 ⇒ ≤0.8)", () => {
    // Even a perfect onboarding score (prior_mean=1) at kSeed=3 reads only 0.8.
    const hi = seedPrior({ priorMean: 1, kSeed: 3 });
    const lo = seedPrior({ priorMean: 0, kSeed: 3 });
    expect(mean(hi.alpha, hi.beta)).toBeCloseTo(0.8, 12);
    expect(mean(lo.alpha, lo.beta)).toBeCloseTo(0.2, 12);
  });
});

// ===========================================================================
// Onboarding clamp (§3: nEff ≤ kSeed, mean ≤ 0.85 until ≥3 behavioral obs)
// ===========================================================================

describe("clampOnboardingPrior", () => {
  it("a normal seeded prior (nEff = kSeed, mean ≤ cap) is returned untouched", () => {
    // seedPrior at kSeed 2–4 can never exceed the cap (Beta mean ≤ 0.8 < 0.85),
    // so a well-formed onboarding prior passes through unchanged.
    const prior = seedPrior({ priorMean: 1, kSeed: 3 }); // Beta mean 0.8
    const clamped = clampOnboardingPrior({
      prior,
      kSeed: 3,
      behavioralObservations: 0,
    });
    expect(clamped.alpha).toBeCloseTo(prior.alpha, 12);
    expect(clamped.beta).toBeCloseTo(prior.beta, 12);
  });

  it("leaves a sub-cap mean untouched", () => {
    const prior = seedPrior({ priorMean: 0.5, kSeed: 3 });
    const clamped = clampOnboardingPrior({
      prior,
      kSeed: 3,
      behavioralObservations: 0,
    });
    expect(clamped.alpha).toBeCloseTo(prior.alpha, 12);
    expect(clamped.beta).toBeCloseTo(prior.beta, 12);
  });

  it("caps the Beta mean at 0.85 on an over-cap prior already at nEff = kSeed", () => {
    // Hand-built prior at nEff = 3 (total = 5, so the nEff bound does NOT fire)
    // with a Beta mean of 0.97 (alpha 4.85, beta 0.15) — above the cap. The mean
    // cap sets the mean EXACTLY to 0.85 keeping total = 5: alpha = 4.25, beta = 0.75.
    const over = { alpha: 4.85, beta: 0.15 };
    const clamped = clampOnboardingPrior({
      prior: over,
      kSeed: 3,
      behavioralObservations: 0,
    });
    expect(effectiveSampleSize(clamped.alpha, clamped.beta)).toBeCloseTo(3, 12);
    expect(mean(clamped.alpha, clamped.beta)).toBeCloseTo(ONBOARDING_MEAN_CAP, 12);
    expect(clamped.alpha).toBeCloseTo(4.25, 12);
    expect(clamped.beta).toBeCloseTo(0.75, 12);
  });

  it("lifts the clamp once behavioral observations reach the gate", () => {
    const over = { alpha: 4.85, beta: 0.15 }; // mean 0.97, clamped pre-gate
    const clamped = clampOnboardingPrior({
      prior: over,
      kSeed: 3,
      behavioralObservations: ONBOARDING_BEHAVIORAL_GATE,
    });
    // Untouched — real behavior governs now; the over-cap mean is allowed.
    expect(clamped.alpha).toBeCloseTo(over.alpha, 12);
    expect(mean(clamped.alpha, clamped.beta)).toBeGreaterThan(ONBOARDING_MEAN_CAP);
  });

  it("enforces nEff ≤ kSeed on an over-seeded prior, preserving the Beta mean", () => {
    // alpha 7, beta 5 ⇒ nEff 10, Beta mean 7/12 ≈ 0.5833 (below the cap, so only
    // the nEff bound fires). Shrinking total 12 → 5 keeps the mean EXACTLY 0.5833:
    // alpha = 0.5833·5 = 2.9167, beta = 2.0833.
    const over = { alpha: 7, beta: 5 };
    const clamped = clampOnboardingPrior({
      prior: over,
      kSeed: 3,
      behavioralObservations: 0,
    });
    expect(effectiveSampleSize(clamped.alpha, clamped.beta)).toBeCloseTo(3, 12);
    expect(mean(clamped.alpha, clamped.beta)).toBeCloseTo(7 / 12, 12);
    expect(clamped.alpha).toBeCloseTo((7 / 12) * 5, 12);
  });

  it("clamps BOTH at once: over-seeded AND over-cap → nEff = kSeed, mean = cap", () => {
    // nEff 18 (total 20) AND mean 0.95 (alpha 19, beta 1): both bounds fire.
    const over = { alpha: 19, beta: 1 };
    const clamped = clampOnboardingPrior({
      prior: over,
      kSeed: 3,
      behavioralObservations: 0,
    });
    expect(effectiveSampleSize(clamped.alpha, clamped.beta)).toBeCloseTo(3, 12);
    expect(mean(clamped.alpha, clamped.beta)).toBeCloseTo(ONBOARDING_MEAN_CAP, 12);
  });
});

// ===========================================================================
// Per-completion update (§3)
// ===========================================================================

const NOW = new Date("2026-06-22T00:00:00.000Z");
const daysAgo = (d: number) =>
  new Date(NOW.getTime() - d * 86_400_000);

describe("updateProfile — clean completion", () => {
  it("a clean positive completion raises mean AND confidence", () => {
    const prior = seedPrior({ priorMean: 0.5, kSeed: 3 }); // alpha 2.5 beta 2.5
    const before = {
      mean: mean(prior.alpha, prior.beta),
      conf: confidence(prior.alpha, prior.beta, 4),
    };
    const r = updateProfile({
      alpha: prior.alpha,
      beta: prior.beta,
      lastObservedAt: null,
      now: NOW,
      halfLifeDays: 30,
      signal: 1,
      weight: 1,
      decays: true,
      nConf: 4,
    });
    // decay = 1 (no prior time), alpha' = 1 + (2.5-1) + 1 = 3.5, beta' = 1 + 1.5 + 0 = 2.5
    expect(r.alpha).toBeCloseTo(3.5, 12);
    expect(r.beta).toBeCloseTo(2.5, 12);
    expect(r.mean).toBeGreaterThan(before.mean);
    expect(r.confidence).toBeGreaterThan(before.conf);
    expect(r.decay).toBe(1);
  });

  it("confidence is lower for a fresh respondent than a veteran at same mean", () => {
    // Fresh: nEff ≈ 0
    const fresh = updateProfile({
      alpha: 1,
      beta: 1,
      lastObservedAt: null,
      now: NOW,
      halfLifeDays: 30,
      signal: 1,
      weight: 1,
      decays: true,
      nConf: 4,
    });
    // Veteran: 200 prior completions all at 0.75 → big alpha/beta.
    const veteran = updateProfile({
      alpha: 151,
      beta: 51, // nEff 200, mean ~0.748
      lastObservedAt: NOW, // no elapsed time → no decay
      now: NOW,
      halfLifeDays: 30,
      signal: 1,
      weight: 1,
      decays: true,
      nConf: 4,
    });
    expect(veteran.confidence).toBeGreaterThan(fresh.confidence);
    expect(fresh.confidence).toBeLessThan(0.5);
    expect(veteran.confidence).toBeGreaterThan(0.99);
  });
});

describe("updateProfile — decay (trait vs state)", () => {
  it("a stale STATE dim reverts toward prior with LOWER confidence", () => {
    // A veteran-ish state posterior, then go quiet for 3 half-lives.
    const stale = { alpha: 31, beta: 11 }; // nEff 40, mean ~0.738
    const confBefore = confidence(stale.alpha, stale.beta, 4);
    const r = updateProfile({
      alpha: stale.alpha,
      beta: stale.beta,
      lastObservedAt: daysAgo(90), // 3 × halfLife of 30
      now: NOW,
      halfLifeDays: 30,
      signal: 0.5, // neutral new obs so movement is decay-driven
      weight: 1,
      decays: true,
      nConf: 4,
    });
    // decay = exp(-3) ≈ 0.0498
    expect(r.decay).toBeCloseTo(Math.exp(-3), 12);
    // Evidence collapsed: nEff far smaller than before.
    expect(effectiveSampleSize(r.alpha, r.beta)).toBeLessThan(
      effectiveSampleSize(stale.alpha, stale.beta),
    );
    expect(r.confidence).toBeLessThan(confBefore);
    // Mean pulled back toward 0.5 (the prior) vs the stale 0.738.
    expect(r.mean).toBeLessThan(mean(stale.alpha, stale.beta));
    expect(r.mean).toBeGreaterThan(0.5);
  });

  it("a TRAIT dim does NOT decay (decays:false ⇒ decay = 1)", () => {
    const veteran = { alpha: 31, beta: 11 };
    const r = updateProfile({
      alpha: veteran.alpha,
      beta: veteran.beta,
      lastObservedAt: daysAgo(365), // a year of silence
      now: NOW,
      halfLifeDays: null,
      signal: 1,
      weight: 1,
      decays: false,
      nConf: 5,
    });
    expect(r.decay).toBe(1);
    // No forgetting: alpha' = veteran.alpha + 1 exactly.
    expect(r.alpha).toBeCloseTo(32, 12);
    expect(r.beta).toBeCloseTo(11, 12);
  });

  it("state dim with null halfLife is treated as no decay", () => {
    const r = updateProfile({
      alpha: 10,
      beta: 10,
      lastObservedAt: daysAgo(100),
      now: NOW,
      halfLifeDays: null,
      signal: 1,
      weight: 1,
      decays: true,
      nConf: 4,
    });
    expect(r.decay).toBe(1);
  });

  it("a future/zero elapsed time yields decay = 1 (no negative days)", () => {
    const r = updateProfile({
      alpha: 5,
      beta: 5,
      lastObservedAt: new Date(NOW.getTime() + 86_400_000), // 'last seen' in the future
      now: NOW,
      halfLifeDays: 30,
      signal: 1,
      weight: 1,
      decays: true,
      nConf: 4,
    });
    expect(r.decay).toBe(1);
  });
});

describe("updateProfile — weight semantics", () => {
  it("weight = 0 produces no movement (after any decay)", () => {
    // No elapsed time so decay = 1; a zero-weight obs leaves the posterior intact.
    const r = updateProfile({
      alpha: 4,
      beta: 2,
      lastObservedAt: NOW,
      now: NOW,
      halfLifeDays: 30,
      signal: 1,
      weight: 0,
      decays: true,
      nConf: 4,
    });
    expect(r.alpha).toBeCloseTo(4, 12);
    expect(r.beta).toBeCloseTo(2, 12);
  });

  it("a 0.1 down-weighted obs moves the posterior only slightly", () => {
    const r = updateProfile({
      alpha: 3,
      beta: 3,
      lastObservedAt: NOW,
      now: NOW,
      halfLifeDays: 30,
      signal: 1,
      weight: 0.1,
      decays: true,
      nConf: 4,
    });
    expect(r.alpha).toBeCloseTo(3.1, 12); // +0.1·1
    expect(r.beta).toBeCloseTo(3, 12); // +0.1·0
  });
});

// ===========================================================================
// reliabilityWeight (§3 fraud → weights, with precedence)
// ===========================================================================

describe("reliabilityWeight — precedence", () => {
  it("clean (no flags) → w = 1, no override", () => {
    const r = reliabilityWeight([]);
    expect(r.weight).toBe(1);
    expect(r.protocolOverride).toBeNull();
    expect(r.reason).toBe("clean");
  });

  it("too_fast → w = 0 (no movement)", () => {
    const r = reliabilityWeight(["too_fast"]);
    expect(r.weight).toBe(0);
    expect(r.reason).toBe("zero_too_fast");
  });

  it("velocity → w = 0", () => {
    const r = reliabilityWeight(["velocity"]);
    expect(r.weight).toBe(0);
    expect(r.reason).toBe("zero_velocity");
  });

  it("too_fast wins over a generic down-weight flag (precedence)", () => {
    const r = reliabilityWeight(["device_dup", "too_fast"]);
    expect(r.weight).toBe(0);
    expect(r.reason).toBe("zero_too_fast");
  });

  it("a generic fraud flag → w ≈ 0.1 (Huber down-weight, not discarded)", () => {
    const r = reliabilityWeight(["device_dup"]);
    expect(r.weight).toBeCloseTo(0.1, 12);
    expect(r.reason).toBe("downweight");
  });

  it("attention_fail → o_d = 0 OVERRIDE on protocol_adherence", () => {
    const r = reliabilityWeight(["attention_fail"]);
    expect(r.protocolOverride).toEqual({
      dimension: "protocol_adherence",
      signal: 0,
    });
    // attention_fail is itself a flag → down-weight, not a hard zero.
    expect(r.weight).toBeCloseTo(0.1, 12);
    expect(r.reason).toBe("downweight");
  });

  it("attention_fail override survives a too_fast hard-zero", () => {
    const r = reliabilityWeight(["attention_fail", "too_fast"]);
    expect(r.weight).toBe(0);
    expect(r.protocolOverride).toEqual({
      dimension: "protocol_adherence",
      signal: 0,
    });
  });

  it("a Sybil cluster (device_dup + phone_dup + vpa_dup) contributes ONCE, not thrice", () => {
    const trio = reliabilityWeight(["device_dup", "phone_dup", "vpa_dup"]);
    const single = reliabilityWeight(["device_dup"]);
    // One shared down-weight: 0.1, not 0.1³ and not three contributions.
    expect(trio.weight).toBeCloseTo(0.1, 12);
    expect(trio.weight).toBe(single.weight);
    expect(trio.reason).toBe("downweight");
  });
});

// ===========================================================================
// trait_mean / recent_mean (§3)
// ===========================================================================

describe("traitMean / recentMean", () => {
  it("traitMean is the undecayed Beta mean", () => {
    expect(traitMean(3, 1)).toBe(0.75);
  });

  it("recentMean of a trait (null halfLife) equals traitMean", () => {
    const a = 31;
    const b = 11;
    expect(
      recentMean({
        alpha: a,
        beta: b,
        lastObservedAt: daysAgo(100),
        now: NOW,
        halfLifeDays: null,
      }),
    ).toBeCloseTo(traitMean(a, b), 12);
  });

  it("recentMean of a stale state dim drifts toward 0.5 vs traitMean", () => {
    const a = 31; // mean ~0.738
    const b = 11;
    const recent = recentMean({
      alpha: a,
      beta: b,
      lastObservedAt: daysAgo(120), // 4 half-lives at H=30
      now: NOW,
      halfLifeDays: 30,
    });
    expect(recent).toBeLessThan(traitMean(a, b));
    expect(recent).toBeGreaterThan(0.5);
    // recent_mean and trait_mean genuinely diverge for a ghosting respondent.
    expect(Math.abs(recent - traitMean(a, b))).toBeGreaterThan(0.05);
  });
});

// ===========================================================================
// Per-dimension config (§2/§3)
// ===========================================================================

describe("QUALITY_DIMENSION_CONFIG", () => {
  it("covers every dimension exactly", () => {
    const configured = Object.keys(QUALITY_DIMENSION_CONFIG).sort();
    expect(configured).toEqual([...QUALITY_DIMENSIONS].sort());
  });

  it("traits never decay (halfLifeDays null); states have 21–60d half-lives", () => {
    for (const dim of QUALITY_DIMENSIONS) {
      const c = QUALITY_DIMENSION_CONFIG[dim];
      if (c.kind === "trait") {
        expect(c.halfLifeDays).toBeNull();
        expect(dimensionDecays(dim)).toBe(false);
      } else {
        expect(c.halfLifeDays).not.toBeNull();
        expect(c.halfLifeDays!).toBeGreaterThanOrEqual(21);
        expect(c.halfLifeDays!).toBeLessThanOrEqual(60);
        expect(dimensionDecays(dim)).toBe(true);
      }
    }
  });

  it("kSeed is small (2–4) for every dimension (§3 onboarding can't label)", () => {
    for (const dim of QUALITY_DIMENSIONS) {
      const c = QUALITY_DIMENSION_CONFIG[dim];
      expect(c.kSeed).toBeGreaterThanOrEqual(2);
      expect(c.kSeed).toBeLessThanOrEqual(4);
      expect(c.nConf).toBeGreaterThan(0);
    }
  });

  it("the §2/§3 trait/state classification is exactly as designed", () => {
    expect(dimensionConfig("language_comfort_ta").kind).toBe("trait");
    expect(dimensionConfig("language_comfort_en").kind).toBe("trait");
    expect(dimensionConfig("local_context_salience").kind).toBe("trait");
    expect(dimensionConfig("expressive_richness").kind).toBe("trait");
    expect(dimensionConfig("identity_confidence").kind).toBe("trait");
    expect(dimensionConfig("experimental_neutrality").kind).toBe("trait");
    expect(dimensionConfig("protocol_adherence").kind).toBe("state");
    expect(dimensionConfig("attentive_deliberateness").kind).toBe("state");
    expect(dimensionConfig("reliability").kind).toBe("state");
    expect(dimensionConfig("device_session_stability").kind).toBe("state");
  });
});

// ===========================================================================
// Monotonicity / bounds — end-to-end fuzz
// ===========================================================================

describe("bounds & monotonicity", () => {
  it("mean stays in [0,1] and confidence in [0,1) across a random walk", () => {
    let alpha = 1;
    let beta = 1;
    let last: Date | null = null;
    let t = new Date("2026-01-01T00:00:00.000Z");
    // Deterministic LCG so the test is reproducible.
    let seed = 12345;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let i = 0; i < 500; i++) {
      const signal = rand();
      const weight = [0, 0.1, 1][Math.floor(rand() * 3)];
      t = new Date(t.getTime() + Math.floor(rand() * 50) * 86_400_000);
      const r = updateProfile({
        alpha,
        beta,
        lastObservedAt: last,
        now: t,
        halfLifeDays: 30,
        signal,
        weight,
        decays: true,
        nConf: 4,
      });
      expect(r.mean).toBeGreaterThanOrEqual(-EPS);
      expect(r.mean).toBeLessThanOrEqual(1 + EPS);
      expect(r.confidence).toBeGreaterThanOrEqual(0);
      expect(r.confidence).toBeLessThan(1);
      expect(r.alpha).toBeGreaterThan(0);
      expect(r.beta).toBeGreaterThan(0);
      alpha = r.alpha;
      beta = r.beta;
      last = t;
    }
  });

  it("repeated positive clean completions push mean up monotonically (no decay)", () => {
    let alpha = 2.5;
    let beta = 2.5;
    let prevMean = mean(alpha, beta);
    for (let i = 0; i < 20; i++) {
      const r = updateProfile({
        alpha,
        beta,
        lastObservedAt: NOW,
        now: NOW, // no elapsed time → no decay → pure accumulation
        halfLifeDays: 30,
        signal: 1,
        weight: 1,
        decays: true,
        nConf: 4,
      });
      expect(r.mean).toBeGreaterThan(prevMean - EPS);
      expect(r.confidence).toBeLessThan(1);
      prevMean = r.mean;
      alpha = r.alpha;
      beta = r.beta;
    }
    // 2.5 + 20 = 22.5 over 25 = exactly 0.9.
    expect(prevMean).toBeCloseTo(0.9, 12);
    expect(prevMean).toBeGreaterThan(0.85);
  });

  it("close() helper sanity (keeps the import used)", () => {
    expect(close(0.5, 0.5)).toBe(true);
  });
});
