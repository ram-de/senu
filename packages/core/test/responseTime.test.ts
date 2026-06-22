import { describe, expect, it } from "vitest";
import {
  RESPONSE_TIME_WARMUP_MIN,
  RESPONSE_TIME_Z_THRESHOLD,
  isBorderlineByResponseTime,
  responseTimeZScore,
} from "../src/index.js";

describe("responseTimeZScore", () => {
  it("computes (durationS − mean) / stddev", () => {
    expect(responseTimeZScore(60, { mean: 60, stddev: 10 })).toBe(0);
    expect(responseTimeZScore(50, { mean: 60, stddev: 10 })).toBe(-1);
    expect(responseTimeZScore(90, { mean: 60, stddev: 10 })).toBe(3);
  });

  it("is negative for faster-than-mean, positive for slower", () => {
    expect(responseTimeZScore(30, { mean: 60, stddev: 10 })).toBeLessThan(0);
    expect(responseTimeZScore(120, { mean: 60, stddev: 10 })).toBeGreaterThan(0);
  });
});

describe("isBorderlineByResponseTime", () => {
  const base = {
    warmupMin: RESPONSE_TIME_WARMUP_MIN,
    zThreshold: RESPONSE_TIME_Z_THRESHOLD,
  };

  it("never flags before warm-up (count < warmupMin), even if very fast", () => {
    // z = (1 − 60)/10 = −5.9, way past −3, but count is below warm-up.
    expect(
      isBorderlineByResponseTime({
        durationS: 1,
        stats: { count: RESPONSE_TIME_WARMUP_MIN - 1, mean: 60, stddev: 10 },
        ...base,
      }),
    ).toBe(false);
  });

  it("flags a suspiciously fast completion past warm-up (z < −threshold)", () => {
    // z = (29 − 60)/10 = −3.1 < −3.
    expect(
      isBorderlineByResponseTime({
        durationS: 29,
        stats: { count: RESPONSE_TIME_WARMUP_MIN, mean: 60, stddev: 10 },
        ...base,
      }),
    ).toBe(true);
  });

  it("does NOT flag a normal-speed completion", () => {
    // z = (55 − 60)/10 = −0.5.
    expect(
      isBorderlineByResponseTime({
        durationS: 55,
        stats: { count: 100, mean: 60, stddev: 10 },
        ...base,
      }),
    ).toBe(false);
  });

  it("does NOT flag an unusually SLOW completion (one-sided)", () => {
    // z = (200 − 60)/10 = +14: extreme, but slow is not fraud-suspicious.
    expect(
      isBorderlineByResponseTime({
        durationS: 200,
        stats: { count: 100, mean: 60, stddev: 10 },
        ...base,
      }),
    ).toBe(false);
  });

  it("never flags when stddev = 0 (degenerate distribution / div-by-zero guard)", () => {
    expect(
      isBorderlineByResponseTime({
        durationS: 1,
        stats: { count: 100, mean: 60, stddev: 0 },
        ...base,
      }),
    ).toBe(false);
  });

  it("is exclusive at exactly −threshold (z == −threshold ⇒ not borderline)", () => {
    // z = (30 − 60)/10 = −3.0 exactly; strict `<` ⇒ not borderline.
    expect(
      isBorderlineByResponseTime({
        durationS: 30,
        stats: { count: 100, mean: 60, stddev: 10 },
        ...base,
      }),
    ).toBe(false);
    // One tick faster ⇒ z just below −3 ⇒ borderline.
    expect(
      isBorderlineByResponseTime({
        durationS: 29.9,
        stats: { count: 100, mean: 60, stddev: 10 },
        ...base,
      }),
    ).toBe(true);
  });

  it("respects the warm-up boundary exactly (count == warmupMin is eligible)", () => {
    expect(
      isBorderlineByResponseTime({
        durationS: 20,
        stats: { count: RESPONSE_TIME_WARMUP_MIN, mean: 60, stddev: 10 },
        ...base,
      }),
    ).toBe(true);
  });
});
