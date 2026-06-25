import { formatPaise, listAvailableTasks } from "@senu/core";
import { getSession } from "../../../../lib/session";
import { qualityStore, taskStore } from "../../../../lib/stores";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/tasks/list — available studies for the signed-in participant (DESIGN
 * §6 / step 5). Already-completed studies are EXCLUDED by the store (one card =
 * one earnable task). Requires a `participant` session.
 *
 * The reward is returned both as paise (machine) and a formatted ₹ string. The
 * reward chip renders in marigold (≤12%, §2) — never payout-green here; no money
 * is confirmed at the list stage.
 */
export async function GET(): Promise<Response> {
  const session = await getSession();
  if (!session || session.stage !== "participant" || !session.participantId) {
    return Response.json(
      { ok: false, reason: "no_participant_session" },
      { status: 401 },
    );
  }

  // The 3rd arg applies the §8 v0 targeting-spec quality filter (#47): a study
  // with `minimums` only shows to a participant whose profile clears them
  // (mean ≥ θ ∧ nEff ≥ 3). It FAILS OPEN — a quality-store hiccup returns the
  // unfiltered feed, never a blank home (see listAvailableTasks).
  const cards = await listAvailableTasks(
    session.participantId,
    taskStore(),
    qualityStore(),
  );

  return Response.json({
    ok: true,
    tasks: cards.map((c) => {
      const bonusPaise = Number(c.bonusPaise);
      // #129 — a variable-payout (Beat the Clock) study carries a ₹ RANGE: the
      // guaranteed floor (= pricePaise) and the reachable cap from the spec's
      // payoutBounds. Absent ⇒ a FLAT study (the existing base ± fixed-bonus
      // shape), which serializes byte-identically (no new keys). DISPLAY ONLY —
      // the server-side computed payout (#113) stays the sole authority; the cap
      // is the hard cap the server clamps to, nothing beyond it is implied.
      const variablePayout =
        c.rewardMinPaise !== undefined && c.rewardMaxPaise !== undefined;
      return {
        studyId: c.studyId,
        title: c.title,
        pricePaise: Number(c.pricePaise),
        rewardFormatted: formatPaise(Number(c.pricePaise)),
        // The effort-bonus, surfaced up front (founder ask). `bonusPaise === 0`
        // ⇒ no bonus; `bonusFormatted` is null so the client renders no chip.
        // Marigold on the client, never payout-green (§9) — nothing is paid yet.
        bonusPaise,
        bonusFormatted: bonusPaise > 0 ? formatPaise(bonusPaise) : null,
        // Variable-payout RANGE (#129) — added ONLY for a BTC study. A flat study
        // gets NO new keys, so its serialized payload is byte-identical to before
        // (the client keys off `variablePayout` being truthy/absent). The min is the
        // guaranteed floor (= pricePaise); the max is the hard cap the server clamps to.
        ...(variablePayout
          ? {
              variablePayout: true,
              rewardMinPaise: Number(c.rewardMinPaise),
              rewardMaxPaise: Number(c.rewardMaxPaise),
              rewardMinFormatted: formatPaise(Number(c.rewardMinPaise)),
              rewardMaxFormatted: formatPaise(Number(c.rewardMaxPaise)),
            }
          : {}),
        minTimeS: c.minTimeS,
        approxMinutes: Math.max(1, Math.round(c.minTimeS / 60)),
        // Budget full → the card renders greyed/"Full" and can't be started (§cap).
        full: c.full,
      };
    }),
  });
}
