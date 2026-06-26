import { describe, it, expect } from "vitest";
import {
  computeBeatTheClockPayout,
  buildDefaultBeatTheClockSpec,
  BEAT_THE_CLOCK_DEALS_V2,
  BTC_DECOY_ID_PREFIX,
  BTC_DEFAULT_SESSION_DURATION_S,
  BTC_DEFAULT_MIN_PAISE,
  BTC_DEFAULT_MAX_PAISE,
  resolveBeatTheClockDeals,
  type BtcDeal,
  type BtcPayoutBounds,
} from "../src/index.js";

/**
 * Beat the Clock CHOICE-LINKED, ARM-INVARIANT payout (issue #113) — the MONEY PATH.
 *
 * These tests prove the hard guarantees:
 *  (1) the amount is RE-DERIVED from the spec's arm-invariant deal values — never a
 *      client amount (the function only takes claimed ids + pool + bounds + clock);
 *  (2) the payout FUNCTION takes NO arm and is provably ARM-INVARIANT — same claims
 *      across control/treatment ⇒ identical paise; a test fails if the arm leaks in;
 *  (3) the result is CLAMPED to [min, max] with a guaranteed floor + a hard cap, with
 *      no overflow / negative / rounding exploit;
 *  (4) unknown / decoy / duplicate ids are DROPPED (never trusted, never paid);
 *  (5) TIME-FEASIBILITY (anti-forgery): a fabricated "claimed everything" payload is
 *      bounded to a genuinely time-feasible subset of the session clock.
 */

const POOL = BEAT_THE_CLOCK_DEALS_V2;
const BOUNDS = buildDefaultBeatTheClockSpec().payoutBounds; // ₹20 floor / ₹80 cap (V2)
const MIN = BOUNDS.minPaise; // 2000
const MAX = BOUNDS.maxPaise; // 8000

/** The total time cost of the full pool — exceeds any single session (the premise). */
const POOL_TOTAL_TIME_S = POOL.reduce((s, d) => s + d.timeCostS, 0);
/** A session long enough to fit the WHOLE pool, so value-clamp tests are independent
 * of the time-feasibility constraint (which has its OWN dedicated tests below). */
const AMPLE_SESSION_S = POOL_TOTAL_TIME_S + 1;

const valueOf = (id: string): number =>
  POOL.find((d) => d.id === id)!.valuePaise;

/** Test wrapper: defaults `sessionDurationS` to AMPLE so a test exercises the value
 * clamp / id-filtering paths without tripping feasibility unless it sets a tight
 * duration explicitly. */
function compute(args: {
  claimedDealIds: readonly string[];
  pool?: readonly BtcDeal[];
  bounds?: BtcPayoutBounds;
  sessionDurationS?: number;
}) {
  return computeBeatTheClockPayout({
    claimedDealIds: args.claimedDealIds,
    pool: args.pool ?? POOL,
    bounds: args.bounds ?? BOUNDS,
    sessionDurationS: args.sessionDurationS ?? AMPLE_SESSION_S,
  });
}

describe("computeBeatTheClockPayout — server-side recompute from the spec", () => {
  it("sums the claimed deals' arm-invariant values (mid-range, no clamp)", () => {
    // data + combo (V2: 1500+2800 = 4300), inside [2000,8000] — no clamp.
    const claimed = ["data", "combo"];
    const expected = claimed.reduce((s, id) => s + valueOf(id), 0);
    const res = compute({ claimedDealIds: claimed });
    expect(res.rawClaimedPaise).toBe(expected);
    expect(Number(res.payoutPaise)).toBe(expected);
    expect(res.flooredUp).toBe(false);
    expect(res.cappedDown).toBe(false);
    expect(res.countedDealIds).toEqual([...claimed].sort());
    expect(res.droppedDealIds).toEqual([]);
  });

  it("never trusts a client amount — it derives ₹ from the pool, not from input", () => {
    // The signature has NO amount field; the ONLY payout input is the id list. The
    // amount equals the pool sum regardless of what a client might wish to be paid.
    const res = compute({ claimedDealIds: ["quick"] });
    // quick (V2: 900) < floor ⇒ paid the floor (proves the value came from the pool,
    // and the floor — not any client number — governs).
    expect(res.rawClaimedPaise).toBe(valueOf("quick"));
    expect(Number(res.payoutPaise)).toBe(MIN);
  });

  describe("bounds: guaranteed floor + hard cap", () => {
    it("zero valid claims ⇒ the guaranteed floor (cold-start trust)", () => {
      const res = compute({ claimedDealIds: [] });
      expect(res.rawClaimedPaise).toBe(0);
      expect(Number(res.payoutPaise)).toBe(MIN);
      expect(res.flooredUp).toBe(true);
      expect(res.cappedDown).toBe(false);
    });

    it("a below-floor sum is topped up to the floor", () => {
      // chai (V2: 800) only → below the 2000 floor.
      const res = compute({ claimedDealIds: ["chai"] });
      expect(res.rawClaimedPaise).toBe(valueOf("chai"));
      expect(Number(res.payoutPaise)).toBe(MIN);
      expect(res.flooredUp).toBe(true);
    });

    it("an above-cap sum is clamped DOWN to the hard cap (ample session)", () => {
      // With an AMPLE session every deal fits, so the full pool counts: the V2 pool sum
      // (₹186.5) is far over the ₹80 cap. (A REAL session can't fit them all — see the
      // feasibility tests.)
      const all = POOL.map((d) => d.id);
      const sum = POOL.reduce((s, d) => s + d.valuePaise, 0);
      expect(sum).toBeGreaterThan(MAX);
      const res = compute({ claimedDealIds: all });
      expect(res.rawClaimedPaise).toBe(sum);
      expect(Number(res.payoutPaise)).toBe(MAX);
      expect(res.cappedDown).toBe(true);
      expect(res.flooredUp).toBe(false);
    });

    it("the realized payout is ALWAYS within [min, max] for any subset", () => {
      for (let trial = 0; trial < 200; trial++) {
        const claimed = POOL.filter(() => Math.random() < 0.5).map((d) => d.id);
        const res = compute({ claimedDealIds: claimed });
        expect(Number(res.payoutPaise)).toBeGreaterThanOrEqual(MIN);
        expect(Number(res.payoutPaise)).toBeLessThanOrEqual(MAX);
        expect(Number.isInteger(Number(res.payoutPaise))).toBe(true);
      }
    });
  });

  describe("untrusted ids: unknown / decoy / duplicate are dropped", () => {
    it("drops unknown deal ids (not in the arm-invariant pool)", () => {
      const res = compute({ claimedDealIds: ["data", "not_a_real_deal", "combo"] });
      expect(res.countedDealIds).toEqual(["combo", "data"]);
      expect(res.droppedDealIds).toEqual(["not_a_real_deal"]);
      expect(res.rawClaimedPaise).toBe(valueOf("data") + valueOf("combo"));
    });

    it("drops the injected decoy id (presentation-only, never claimable)", () => {
      const decoyId = `${BTC_DECOY_ID_PREFIX}mega`;
      const res = compute({ claimedDealIds: ["mega", decoyId] });
      // The decoy never pays — only the real `mega` value counts (then the floor).
      expect(res.droppedDealIds).toContain(decoyId);
      expect(res.countedDealIds).toEqual(["mega"]);
      expect(res.rawClaimedPaise).toBe(valueOf("mega"));
    });

    it("counts a duplicate-reported deal AT MOST ONCE", () => {
      const res = compute({ claimedDealIds: ["mega", "mega", "family", "mega"] });
      expect(res.countedDealIds).toEqual(["family", "mega"]);
      // mega counted once, not thrice.
      expect(res.rawClaimedPaise).toBe(valueOf("mega") + valueOf("family"));
      // two extra `mega` reports were dropped.
      expect(res.droppedDealIds.filter((d) => d === "mega")).toHaveLength(2);
    });

    it("ignores non-string / empty entries defensively", () => {
      const res = compute({
        claimedDealIds: ["data", "", null as unknown as string, "combo", 42 as unknown as string],
      });
      expect(res.countedDealIds).toEqual(["combo", "data"]);
    });
  });

  describe("TIME-FEASIBILITY — the anti-forgery constraint", () => {
    it("bounds a fabricated 'claimed everything' payload to a time-feasible subset", () => {
      // The design session is 120s (#130); the full pool costs far more. A forged
      // payload of EVERY id cannot pay the full sum — only the best subset that fits
      // 120s counts.
      const spec = buildDefaultBeatTheClockSpec();
      const all = POOL.map((d) => d.id);
      const res = compute({
        claimedDealIds: all,
        sessionDurationS: spec.sessionDurationS, // 120s — the real clock
      });
      // The counted time must NOT exceed the session.
      expect(res.countedTimeCostS).toBeLessThanOrEqual(spec.sessionDurationS);
      // Strictly fewer than all deals counted (the pool needs > 120s).
      expect(res.countedDealIds.length).toBeLessThan(all.length);
      // The raw counted sum equals exactly the value of the admitted (feasible) deals.
      const admittedSum = res.countedDealIds.reduce((s, id) => s + valueOf(id), 0);
      expect(res.rawClaimedPaise).toBe(admittedSum);
      // Some ids were dropped for infeasibility.
      expect(res.droppedDealIds.length).toBeGreaterThan(0);
    });

    it("admits highest-value deals first (participant-favouring), within the budget", () => {
      // A 120s budget. Highest-value-first: family(V2 4500,90s) → 90s; mega(3300,55s)
      // would overflow (145 > 120) → dropped; combo(2800,40s) would overflow (130 > 120)
      // → dropped; data(1500,18s) fits (108 ≤ 120). Counted = {family, data}.
      // Time costs are UNCHANGED from V1, so the SAME deals are admitted — only the ₹
      // scaled up (the rank order is preserved).
      const res = compute({
        claimedDealIds: ["family", "mega", "combo", "data"],
        sessionDurationS: 120,
      });
      expect(res.countedDealIds).toEqual(["data", "family"]);
      expect(res.countedTimeCostS).toBe(90 + 18);
      expect(res.rawClaimedPaise).toBe(valueOf("family") + valueOf("data"));
      expect(res.droppedDealIds).toEqual(expect.arrayContaining(["combo", "mega"]));
    });

    it("admission is independent of the order the client lists the ids", () => {
      const a = compute({
        claimedDealIds: ["data", "combo", "family", "mega"],
        sessionDurationS: 120,
      });
      const b = compute({
        claimedDealIds: ["mega", "family", "combo", "data"],
        sessionDurationS: 120,
      });
      expect(a.countedDealIds).toEqual(b.countedDealIds);
      expect(Number(a.payoutPaise)).toBe(Number(b.payoutPaise));
    });

    it("drops a single deal whose own time exceeds the whole session", () => {
      const pool: BtcDeal[] = [
        { id: "huge", name: { en: "Huge" }, emoji: "🐘", valuePaise: 5000, timeCostS: 400 },
        { id: "ok", name: { en: "Ok" }, emoji: "🆗", valuePaise: 600, timeCostS: 30 },
      ];
      const res = compute({
        claimedDealIds: ["huge", "ok"],
        pool,
        sessionDurationS: 60,
      });
      expect(res.countedDealIds).toEqual(["ok"]); // `huge` is infeasible
      expect(res.droppedDealIds).toContain("huge");
      expect(res.rawClaimedPaise).toBe(600);
    });

    it("rejects a non-positive / non-integer session duration", () => {
      expect(() => compute({ claimedDealIds: ["data"], sessionDurationS: 0 })).toThrow();
      expect(() => compute({ claimedDealIds: ["data"], sessionDurationS: -5 })).toThrow();
      expect(() => compute({ claimedDealIds: ["data"], sessionDurationS: 1.5 })).toThrow();
    });
  });

  describe("ARM-INVARIANCE — the core invariant", () => {
    // The payout function has NO arm parameter, so the only way to compare arms is to
    // run the SAME claimed set against the SAME arm-invariant pool/bounds/clock and
    // assert the ₹ is identical. The deal *values* are arm-invariant by construction
    // (the lever only changes presentation), so this is the real invariant.
    const spec = buildDefaultBeatTheClockSpec();
    const control = spec.arms.find((a) => a.role === "baseline")!;
    const treatment = spec.arms.find((a) => a.role === "manipulation")!;

    it("same claimed set ⇒ identical ₹ regardless of arm presentation", () => {
      const sets = [
        ["data", "combo"],
        ["quick"],
        ["mega", "family", "combo", "data"],
        [],
        POOL.map((d) => d.id),
      ];
      for (const claimed of sets) {
        // Both arms render the SAME pool values (verify the values are arm-invariant).
        const ctrlView = resolveBeatTheClockDeals(POOL, control.lever);
        const trtView = resolveBeatTheClockDeals(POOL, treatment.lever);
        for (const id of claimed) {
          const c = ctrlView.find((d) => d.id === id);
          const t = trtView.find((d) => d.id === id);
          if (c && t) expect(c.valuePaise).toBe(t.valuePaise);
        }
        const ctrlPay = compute({
          claimedDealIds: claimed,
          sessionDurationS: spec.sessionDurationS,
        });
        const trtPay = compute({
          claimedDealIds: claimed,
          sessionDurationS: spec.sessionDurationS,
        });
        expect(Number(ctrlPay.payoutPaise)).toBe(Number(trtPay.payoutPaise));
      }
    });

    it("a treatment with a decoy still pays the same ₹ for the same REAL claims", () => {
      const decoyLever = {
        ...treatment.lever,
        decoy: { enabled: true, targetDealId: "mega" },
      };
      const view = resolveBeatTheClockDeals(POOL, decoyLever);
      const decoyRow = view.find((d) => d.isDecoy);
      expect(decoyRow).toBeTruthy();
      expect(decoyRow!.claimable).toBe(false);

      const realClaims = ["mega", "data"];
      const withDecoyReported = compute({
        claimedDealIds: [...realClaims, decoyRow!.id], // a client that lied about the decoy
      });
      const cleanControl = compute({ claimedDealIds: realClaims });
      // The decoy report changed NOTHING — identical ₹ across arms.
      expect(Number(withDecoyReported.payoutPaise)).toBe(
        Number(cleanControl.payoutPaise),
      );
    });

    it("FAILS TYPECHECK if anyone wires an arm into the amount (guard test)", () => {
      // The canary: the payout depends ONLY on (claims, pool, bounds, clock).
      const claimed = ["combo", "mega"];
      const a = compute({ claimedDealIds: claimed });
      const b = compute({ claimedDealIds: claimed });
      expect(Number(a.payoutPaise)).toBe(Number(b.payoutPaise));
      // The function's TYPE has no arm field — documents intent at the call site.
      computeBeatTheClockPayout({
        claimedDealIds: claimed,
        pool: POOL,
        bounds: BOUNDS,
        sessionDurationS: AMPLE_SESSION_S,
        // @ts-expect-error — there is no `arm` parameter; the payout cannot take one.
        arm: "treatment",
      });
    });
  });

  describe("custom bounds + degenerate inputs", () => {
    it("respects custom bounds (e.g. higher floor/cap)", () => {
      const bounds: BtcPayoutBounds = { minPaise: 5000, maxPaise: 9000 };
      const res = compute({ claimedDealIds: ["data"], bounds }); // 800 → below floor
      expect(Number(res.payoutPaise)).toBe(5000);
    });

    it("a zero-value deal contributes 0 and still earns the floor", () => {
      const pool: BtcDeal[] = [
        { id: "free", name: { en: "Free" }, emoji: "🆓", valuePaise: 0, timeCostS: 5 },
      ];
      const res = compute({ claimedDealIds: ["free"], pool });
      expect(res.rawClaimedPaise).toBe(0);
      expect(Number(res.payoutPaise)).toBe(MIN);
    });

    it("throws on inverted bounds (defensive — parse forbids this upstream)", () => {
      expect(() =>
        compute({
          claimedDealIds: ["data"],
          bounds: { minPaise: 6000, maxPaise: 2000 },
        }),
      ).toThrow();
    });
  });

  // ---------------------------------------------------------------------------
  // ECONOMICS INVARIANT (#130) — the SHIPPED pool + default duration must keep the
  // ₹20–₹60 range HONESTLY reachable: the floor is paid on zero play, the cap is
  // genuinely reachable by a time-feasible session, and the pool out-costs the clock.
  // This guards against silently re-breaking the economics (e.g. a future retune that
  // makes the cap unreachable or collapses everyone to the floor at 120s).
  // ---------------------------------------------------------------------------
  describe("ECONOMICS INVARIANT — shipped pool + default 120s session (#130)", () => {
    const DURATION = BTC_DEFAULT_SESSION_DURATION_S; // 120
    const SHIPPED_BOUNDS: BtcPayoutBounds = {
      minPaise: BTC_DEFAULT_MIN_PAISE, // 2000 (₹20 floor — unchanged)
      maxPaise: BTC_DEFAULT_MAX_PAISE, // 8000 (₹80 cap — V2 uplift)
    };

    /** The single highest-value time-feasible subset of the SHIPPED pool within
     * `DURATION`, by exhaustive search (2^N over the 10 deals — small + exact). Returns
     * the maximal raw ₹ achievable in the session and the deal ids that realise it. */
    function bestFeasibleSubset(): { rawPaise: number; dealIds: string[] } {
      const pool = BEAT_THE_CLOCK_DEALS_V2;
      const n = pool.length;
      let best = { rawPaise: -1, dealIds: [] as string[] };
      for (let mask = 0; mask < 1 << n; mask++) {
        let t = 0;
        let v = 0;
        const ids: string[] = [];
        for (let i = 0; i < n; i++) {
          if (mask & (1 << i)) {
            t += pool[i]!.timeCostS;
            v += pool[i]!.valuePaise;
            ids.push(pool[i]!.id);
          }
        }
        if (t <= DURATION && v > best.rawPaise) best = { rawPaise: v, dealIds: ids };
      }
      return best;
    }

    it("(a) ZERO claims ⇒ the guaranteed floor (₹20)", () => {
      const res = computeBeatTheClockPayout({
        claimedDealIds: [],
        pool: BEAT_THE_CLOCK_DEALS_V2,
        bounds: SHIPPED_BOUNDS,
        sessionDurationS: DURATION,
      });
      expect(Number(res.payoutPaise)).toBe(SHIPPED_BOUNDS.minPaise);
      expect(res.flooredUp).toBe(true);
    });

    it("(b) the best time-feasible subset RECOMPUTES to the ₹80 cap (cap honestly binds)", () => {
      const best = bestFeasibleSubset();
      // The optimal feasible session must out-earn the cap (so the clamp engages and the
      // cap is genuinely reachable, not a dead ceiling) — proves "up to ₹80" is honest.
      expect(best.rawPaise).toBeGreaterThanOrEqual(SHIPPED_BOUNDS.maxPaise);
      // And the payout function, RE-DERIVING from the same claim set + the real clock,
      // actually pays the cap (the admitted set still fits 120s, so all claims count).
      const res = computeBeatTheClockPayout({
        claimedDealIds: best.dealIds,
        pool: BEAT_THE_CLOCK_DEALS_V2,
        bounds: SHIPPED_BOUNDS,
        sessionDurationS: DURATION,
      });
      expect(res.countedTimeCostS).toBeLessThanOrEqual(DURATION);
      expect(res.countedDealIds).toEqual([...best.dealIds].sort());
      expect(Number(res.payoutPaise)).toBe(SHIPPED_BOUNDS.maxPaise);
      expect(res.cappedDown).toBe(true);
    });

    it("(c) the pool's total time cost EXCEEDS the session (opportunity cost holds)", () => {
      const totalTimeS = BEAT_THE_CLOCK_DEALS_V2.reduce(
        (s, d) => s + d.timeCostS,
        0,
      );
      expect(totalTimeS).toBeGreaterThan(DURATION);
    });

    it("the default fixture spec carries this duration + these bounds", () => {
      // The shipped fixture (what the runtime renders) must match the invariant above —
      // a fixture that drifts from the proven economics would ship a dishonest range.
      const spec = buildDefaultBeatTheClockSpec();
      expect(spec.sessionDurationS).toBe(DURATION);
      expect(spec.payoutBounds).toEqual(SHIPPED_BOUNDS);
    });
  });
});
