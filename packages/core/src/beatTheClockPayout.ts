/**
 * Beat the Clock — the CHOICE-LINKED, ARM-INVARIANT, bounded payout computation
 * (issue ram-de/senu#113; sidira#484). The MONEY PATH.
 *
 * Every OTHER Study Studio task type keeps the existing PAYOUT FIREWALL: the
 * in-game choice never moves the payout (flat base + quality bonus). Beat the Clock
 * is the deliberate, opt-in OPPOSITE — the realized ₹ IS a function of the
 * participant's in-session choices (which cash "deals" they chose to claim, paying
 * real in-session time for each). This module computes that amount, and it does so
 * WITHOUT reintroducing the bias the firewall prevents, by enforcing one strict
 * safety property:
 *
 *   ── ARM-INVARIANCE (the core invariant) ──────────────────────────────────────
 *   The payout FUNCTION (claimed deals → ₹) is IDENTICAL across arms. The arm may
 *   influence WHICH deals a participant claims (that is the behavioral effect we
 *   measure), but two participants who claim the SAME set of deals MUST receive the
 *   SAME ₹ regardless of arm. Expected payout must NOT be a function of the arm.
 *
 * This holds BY CONSTRUCTION here: `computeBeatTheClockPayout` takes NO arm input
 * (it is not in the signature, so it cannot be wired in), and it derives ₹ ONLY
 * from the spec's arm-INVARIANT deal pool values — never from anything the lever
 * touches (sort order, badge, savings framing, timer, decoy). The decoy is
 * non-claimable and carries a `decoy:` id, so it can never enter the trust set even
 * if a client reports it. The payout is `clamp(Σ claimed valuePaise, [min, max])`.
 *
 * SERVER-SIDE RECOMPUTE ONLY: the client may REPORT which deal ids it claimed, but
 * the server NEVER trusts a client-sent amount. It re-derives ₹ from the spec's deal
 * values + bounds. Unknown ids, non-claimable ids (the decoy), and duplicates are
 * dropped — a claim only counts if it names a REAL, claimable pool deal, and counts
 * AT MOST ONCE.
 *
 * TIME-FEASIBILITY (the anti-forgery constraint): every claim costs real in-session
 * SECONDS (`timeCostS`), and the pool collectively costs FAR MORE time than the
 * session allows (the opportunity-cost premise — `parseBeatTheClockSpec` enforces it).
 * A claim only counts if the participant could PHYSICALLY have completed it within the
 * session: the server admits counted claims only while their cumulative `timeCostS`
 * fits `sessionDurationS`, and DROPS the rest as time-infeasible. Without this, a
 * participant who edits the POST body to assert EVERY deal id would mint the hard cap
 * without spending the time — the exploit codex flagged. The admission order is
 * deterministic + participant-favouring (highest ₹ first), so the counted set is the
 * best time-feasible subset of what they reported, never more than the clock permits.
 *
 * BOUNDS + TRUST FLOOR: the realized amount is clamped to
 * `[payoutBounds.minPaise, payoutBounds.maxPaise]`. The FLOOR is guaranteed even on
 * ZERO valid claims (cold-start trust — a participant who engaged but banked nothing
 * still earns the floor). The CAP is HARD (a near-optimal session can't exceed it,
 * and no authoring/serialization quirk can pay beyond it). All paise are validated
 * as safe non-negative integers (`money.ts`), so there is no overflow, negative, or
 * rounding exploit.
 *
 * Pure, IO-free, deterministic: the same `(claimedDealIds, pool, bounds)` always
 * yields the same amount. The HMAC-signed-completion + idempotent-ledger discipline
 * that turns this amount into a single, never-double-paid payout lives at the server
 * edge (the PWA submit route → `applyCompletion`); this module only computes the
 * arm-invariant number.
 */

import type { BtcDeal, BtcPayoutBounds } from "./beatTheClock.js";
import { BTC_DECOY_ID_PREFIX } from "./beatTheClockRuntime.js";
import { paise, type Paise } from "./money.js";

/** The fully-explained result of a choice-linked payout computation. Beyond the
 * realized `payoutPaise`, it reports the audit trail the analysis/export wants: the
 * REAL, claimable, de-duplicated deal ids that counted, the ids that were DROPPED
 * (unknown / decoy / non-claimable / duplicate — never trusted), the pre-clamp raw
 * sum, and whether the clamp engaged. None of these is the arm. */
export interface BeatTheClockPayoutResult {
  /** The realized payout in integer paise — `clamp(Σ counted valuePaise, bounds)`. */
  payoutPaise: Paise;
  /** The Σ of counted deal values BEFORE the clamp (integer paise ≥ 0). */
  rawClaimedPaise: number;
  /** The REAL, claimable, de-duplicated, TIME-FEASIBLE pool deal ids that counted
   * (sorted). These collectively fit within `sessionDurationS`. */
  countedDealIds: string[];
  /** Reported ids that were DROPPED (unknown / decoy / non-claimable / duplicate /
   * time-infeasible — they would not fit in the session alongside the counted ones). */
  droppedDealIds: string[];
  /** The cumulative `timeCostS` of the counted deals (≤ `sessionDurationS`). */
  countedTimeCostS: number;
  /** True iff the raw sum was below the floor (the trust floor topped it up). */
  flooredUp: boolean;
  /** True iff the raw sum exceeded the cap (the hard cap clamped it down). */
  cappedDown: boolean;
}

/** Clamp a non-negative integer paise amount into `[min, max]`. Asserts the inputs
 * are safe non-negative integers (`money.ts`), so the result is always a valid
 * `Paise` with no overflow / negative / rounding path. Requires `min <= max`
 * (enforced upstream by `parseBeatTheClockSpec`; re-checked defensively). */
function clampPaise(rawPaise: number, bounds: BtcPayoutBounds): Paise {
  const min = paise(bounds.minPaise);
  const max = paise(bounds.maxPaise);
  if (min > max) {
    throw new Error(
      `beat-the-clock payout bounds invalid: minPaise (${min}) > maxPaise (${max})`,
    );
  }
  const raw = paise(rawPaise); // asserts safe, non-negative integer
  if (raw < min) return min;
  if (raw > max) return max;
  return raw;
}

/**
 * Compute the ARM-INVARIANT, server-side, bounded choice-linked Beat the Clock
 * payout from the deals the participant CLAIMED.
 *
 * ⚠️ THE SIGNATURE TAKES NO ARM, BY DESIGN. The arm is intentionally absent so it
 * is structurally impossible to make the payout a function of the arm. The payout is
 * derived ONLY from `pool` (arm-invariant deal values) + `bounds` (arm-invariant) +
 * the `claimedDealIds` the participant actually banked. See the module header for the
 * full arm-invariance argument; `beatTheClockPayout.test.ts` proves it (same claims
 * across `control`/`treatment` ⇒ identical paise; a test fails if anyone wires the
 * arm in).
 *
 * SERVER TRUST: `claimedDealIds` is UNTRUSTED client input. A reported id COUNTS
 * only when it names a REAL, claimable deal in `pool`, it counts AT MOST ONCE, and it
 * is TIME-FEASIBLE within the session. Dropped (and reported in `droppedDealIds`):
 *   - unknown ids (not in the pool),
 *   - the injected DECOY (`decoy:<id>` ids, and any pool id whose deal is somehow
 *     not a real claimable — defensively),
 *   - duplicate reports of the same id (banked once, counted once),
 *   - TIME-INFEASIBLE claims: once the cumulative `timeCostS` of accepted claims
 *     would exceed `sessionDurationS`, further claims are dropped (a participant
 *     cannot complete more deals than the clock allows — the anti-forgery constraint).
 * The amount is `clamp(Σ counted valuePaise, [minPaise, maxPaise])` — the floor is
 * guaranteed even on zero counted claims; the cap is hard.
 */
export function computeBeatTheClockPayout(input: {
  /** The deal ids the participant reported claiming (UNTRUSTED client input). */
  claimedDealIds: readonly string[];
  /** The arm-INVARIANT deal pool (the template trust root) — values come from here. */
  pool: readonly BtcDeal[];
  /** The arm-INVARIANT realized-payout bounds (the floor + the hard cap). */
  bounds: BtcPayoutBounds;
  /** The session duration in SECONDS — the TIME BUDGET counted claims must fit in.
   * Counted claims whose cumulative `timeCostS` would exceed this are time-infeasible
   * and dropped (the anti-forgery constraint). Must be a positive integer. */
  sessionDurationS: number;
}): BeatTheClockPayoutResult {
  const { claimedDealIds, pool, bounds, sessionDurationS } = input;

  if (!Number.isInteger(sessionDurationS) || sessionDurationS <= 0) {
    throw new Error(
      `beat-the-clock payout: sessionDurationS must be a positive integer (got ${sessionDurationS})`,
    );
  }

  // Index the pool by id. EVERY real pool deal is claimable; the injected decoy is
  // NOT a pool deal (it carries a `decoy:` id and lives only in the rendered view),
  // so a decoy id is unknown to this map and is dropped below.
  const byId = new Map<string, BtcDeal>(pool.map((d) => [d.id, d]));

  // First pass: resolve reported ids to REAL, claimable, de-duplicated pool deals.
  // Unknown / decoy / duplicate ids are dropped here (independent of feasibility).
  const resolved = new Map<string, BtcDeal>(); // id → deal (de-duplicated, real)
  const dropped: string[] = [];

  for (const rawId of claimedDealIds) {
    // Defensive: ignore non-string entries that slipped past a loose client shape.
    if (typeof rawId !== "string" || rawId.length === 0) {
      continue;
    }
    // The decoy is presentation-only and never claimable — never a payout trust
    // root. Drop any `decoy:` id outright (it would also miss `byId`, but be explicit).
    if (rawId.startsWith(BTC_DECOY_ID_PREFIX)) {
      dropped.push(rawId);
      continue;
    }
    const deal = byId.get(rawId);
    if (!deal) {
      dropped.push(rawId); // unknown id — not in the arm-invariant pool
      continue;
    }
    if (resolved.has(rawId)) {
      dropped.push(rawId); // duplicate report — a deal banks at most once
      continue;
    }
    resolved.set(rawId, deal);
  }

  // Second pass — TIME-FEASIBILITY (the anti-forgery constraint): admit resolved
  // claims only while their cumulative `timeCostS` fits `sessionDurationS`. A
  // participant cannot physically complete claims that overflow the session clock, so
  // a fabricated "I claimed everything" payload is bounded to a genuinely-claimable
  // subset. The admission order is DETERMINISTIC and PARTICIPANT-FAVOURING — highest
  // ₹ value first (ties: lower time, then id) — so the counted set is the best
  // time-feasible subset of what was reported, and the result is order-independent of
  // how the client happened to list the ids. This takes NO arm (arm-invariant).
  const ordered = [...resolved.values()].sort(
    (a, b) =>
      b.valuePaise - a.valuePaise ||
      a.timeCostS - b.timeCostS ||
      a.id.localeCompare(b.id),
  );

  const counted = new Map<string, BtcDeal>();
  let countedTimeCostS = 0;
  for (const deal of ordered) {
    if (countedTimeCostS + deal.timeCostS <= sessionDurationS) {
      counted.set(deal.id, deal);
      countedTimeCostS += deal.timeCostS;
    } else {
      // Time-infeasible alongside the already-accepted claims — drop it. (A single
      // deal whose own time exceeds the whole session is dropped here too.)
      dropped.push(deal.id);
    }
  }

  // Σ of the counted deals' arm-invariant values. Each `valuePaise` is a validated
  // non-negative integer (parse), so the running sum stays a safe non-negative int
  // for any realistic pool; `paise()` in the clamp re-asserts that invariant.
  let rawClaimedPaise = 0;
  for (const deal of counted.values()) {
    rawClaimedPaise += deal.valuePaise;
  }

  const payoutPaise = clampPaise(rawClaimedPaise, bounds);

  return {
    payoutPaise,
    rawClaimedPaise,
    countedDealIds: [...counted.keys()].sort(),
    droppedDealIds: dropped,
    countedTimeCostS,
    flooredUp: rawClaimedPaise < bounds.minPaise,
    cappedDown: rawClaimedPaise > bounds.maxPaise,
  };
}
